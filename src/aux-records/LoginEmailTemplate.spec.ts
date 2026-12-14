/* CasualOS is a set of web-based tools designed to facilitate the creation of real-time, multi-user, context-aware interactive experiences.
 *
 * Copyright (c) 2019-2025 Casual Simulation, Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */
import {
    escapeHtml,
    getTemplatePlaceholders,
    LOGIN_EMAIL_TEMPLATE_SCHEMA,
    MAX_LOGIN_EMAIL_HTML_LENGTH,
    MAX_LOGIN_EMAIL_SUBJECT_LENGTH,
    MAX_LOGIN_EMAIL_TEXT_LENGTH,
    renderLoginEmail,
} from './LoginEmailTemplate';
import type { LoginEmailData } from './LoginEmailTemplate';

describe('LOGIN_EMAIL_TEMPLATE_SCHEMA', () => {
    const valid = {
        subject: 'Sign in to {{studioName}}',
        text: 'Your code is {{code}}',
        html: '<p>Your code is {{ code }}</p>',
    };

    it('should accept a valid template', () => {
        expect(LOGIN_EMAIL_TEMPLATE_SCHEMA.parse(valid)).toEqual(valid);
    });

    it('should accept a template without an HTML body', () => {
        expect(
            LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({
                subject: valid.subject,
                text: valid.text,
            }).success
        ).toBe(true);
        expect(
            LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({
                ...valid,
                html: null,
            }).success
        ).toBe(true);
    });

    it.each([
        ['text', { ...valid, text: 'No code here' }],
        ['html', { ...valid, html: '<p>No code here</p>' }],
    ])('should require {{code}} in the %s body', (field, template) => {
        const result = LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse(template);
        expect(result.success).toBe(false);
        expect(result.error.issues).toEqual([
            expect.objectContaining({
                path: [field],
                message: 'The template must include the {{code}} placeholder.',
            }),
        ]);
    });

    it('should not require {{code}} in the subject', () => {
        expect(
            LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({
                ...valid,
                subject: 'Sign in',
            }).success
        ).toBe(true);
    });

    it.each([
        ['subject', { ...valid, subject: 'Hi {{name}}' }],
        ['text', { ...valid, text: '{{code}} {{password}}' }],
        ['html', { ...valid, html: '{{code}} {{ secret }}' }],
    ])('should reject unknown placeholders in the %s', (field, template) => {
        const result = LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse(template);
        expect(result.success).toBe(false);
        expect(result.error.issues).toEqual([
            expect.objectContaining({
                path: [field],
                message: expect.stringContaining('Unknown placeholder(s)'),
            }),
        ]);
    });

    it.each(['\n', '\r'])(
        'should reject subjects that contain line breaks (%j)',
        (lineBreak) => {
            const result = LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({
                ...valid,
                subject: `Sign in${lineBreak}Bcc: someone@example.com`,
            });
            expect(result.success).toBe(false);
        }
    );

    it.each([
        ['subject', MAX_LOGIN_EMAIL_SUBJECT_LENGTH],
        ['text', MAX_LOGIN_EMAIL_TEXT_LENGTH],
        ['html', MAX_LOGIN_EMAIL_HTML_LENGTH],
    ])('should limit the length of the %s', (field, max) => {
        const value = '{{code}}' + 'a'.repeat(max);
        const result = LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({
            ...valid,
            [field]: value,
        });
        expect(result.success).toBe(false);
    });

    it.each(['subject', 'text'])('should require the %s', (field) => {
        const template: any = { ...valid };
        delete template[field];
        expect(LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse(template).success).toBe(
            false
        );
        expect(
            LOGIN_EMAIL_TEMPLATE_SCHEMA.safeParse({ ...valid, [field]: '' })
                .success
        ).toBe(false);
    });
});

describe('getTemplatePlaceholders()', () => {
    it('should return the placeholders in the template', () => {
        expect(
            getTemplatePlaceholders('{{code}} and {{ address }} and {{code}}')
        ).toEqual(['code', 'address', 'code']);
    });
});

describe('escapeHtml()', () => {
    it('should escape HTML special characters', () => {
        expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
            '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
        );
    });
});

describe('renderLoginEmail()', () => {
    const data: LoginEmailData = {
        code: '123456',
        address: '"bob"<b>@example.com',
        comId: 'myComId',
        studioName: 'Studio\r\nBcc: x <&>',
        expiresInMinutes: '5',
    };

    it('should insert all the placeholders', () => {
        expect(
            renderLoginEmail(
                {
                    subject: 'Code for {{comId}}',
                    text: '{{code}} {{address}} {{comId}} {{studioName}} {{expiresInMinutes}}',
                    html: '{{code}} {{expiresInMinutes}} {{comId}}',
                },
                data
            )
        ).toEqual({
            subject: 'Code for myComId',
            text: '123456 "bob"<b>@example.com myComId Studio\r\nBcc: x <&> 5',
            html: '123456 5 myComId',
        });
    });

    it('should HTML-escape values in the HTML body', () => {
        expect(
            renderLoginEmail(
                {
                    subject: 'Sign in',
                    text: '{{code}}',
                    html: '<p title="{{address}}">{{studioName}} {{code}}</p>',
                },
                data
            ).html
        ).toBe(
            '<p title="&quot;bob&quot;&lt;b&gt;@example.com">Studio\r\nBcc: x &lt;&amp;&gt; 123456</p>'
        );
    });

    it('should remove line breaks from values in the subject', () => {
        expect(
            renderLoginEmail(
                {
                    subject: 'Sign in to {{studioName}}',
                    text: '{{code}}',
                },
                data
            ).subject
        ).toBe('Sign in to Studio Bcc: x <&>');
    });

    it('should allow whitespace inside the braces', () => {
        expect(
            renderLoginEmail(
                {
                    subject: 'Sign in',
                    text: 'Code: {{  code }}',
                },
                data
            )
        ).toEqual({
            subject: 'Sign in',
            text: 'Code: 123456',
        });
    });

    it('should leave unknown placeholders as they are', () => {
        expect(
            renderLoginEmail(
                {
                    subject: 'Sign in',
                    text: '{{code}} {{unknown}}',
                },
                data
            ).text
        ).toBe('123456 {{unknown}}');
    });
});
