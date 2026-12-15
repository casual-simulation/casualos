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
import { z } from 'zod';

/**
 * The placeholders that can be used in a login email template.
 * Placeholders are written as `{{name}}` (whitespace inside the braces is allowed).
 */
export const LOGIN_EMAIL_PLACEHOLDERS = [
    'code',
    'address',
    'comId',
    'studioName',
    'expiresInMinutes',
] as const;

export type LoginEmailPlaceholder = (typeof LOGIN_EMAIL_PLACEHOLDERS)[number];

/**
 * Descriptions of each placeholder, for display in the UI.
 */
export const LOGIN_EMAIL_PLACEHOLDER_DESCRIPTIONS: Record<
    LoginEmailPlaceholder,
    string
> = {
    code: 'The login code that the user needs to enter. Required in the text and HTML bodies.',
    address: 'The email address that the code is being sent to.',
    comId: 'The comID that the user is signing in to.',
    studioName: 'The display name of the studio that owns the comID.',
    expiresInMinutes: 'The number of minutes until the code expires.',
};

/**
 * The maximum length of a login email subject.
 */
export const MAX_LOGIN_EMAIL_SUBJECT_LENGTH = 200;

/**
 * The maximum length of a login email plain-text body.
 */
export const MAX_LOGIN_EMAIL_TEXT_LENGTH = 10_000;

/**
 * The maximum length of a login email HTML body.
 */
export const MAX_LOGIN_EMAIL_HTML_LENGTH = 100_000;

const PLACEHOLDER_REGEX = /\{\{\s*([^{}]*?)\s*\}\}/g;

/**
 * Gets the list of placeholder names that are used in the given template string.
 * @param template The template string.
 */
export function getTemplatePlaceholders(template: string): string[] {
    const names: string[] = [];
    for (let match of template.matchAll(PLACEHOLDER_REGEX)) {
        names.push(match[1]);
    }
    return names;
}

function isKnownPlaceholder(name: string): name is LoginEmailPlaceholder {
    return (LOGIN_EMAIL_PLACEHOLDERS as readonly string[]).includes(name);
}

function unknownPlaceholders(template: string): string[] {
    return getTemplatePlaceholders(template).filter(
        (name) => !isKnownPlaceholder(name)
    );
}

function templateString(maxLength: number, requireCode: boolean) {
    let schema = z
        .string()
        .min(1)
        .max(maxLength)
        .superRefine((value, ctx) => {
            const unknown = unknownPlaceholders(value);
            if (unknown.length > 0) {
                ctx.addIssue({
                    code: 'custom',
                    message: `Unknown placeholder(s): ${unknown
                        .map((n) => `{{${n}}}`)
                        .join(
                            ', '
                        )}. Supported placeholders are: ${LOGIN_EMAIL_PLACEHOLDERS.map(
                        (n) => `{{${n}}}`
                    ).join(', ')}.`,
                });
            }
            if (
                requireCode &&
                !getTemplatePlaceholders(value).includes('code')
            ) {
                ctx.addIssue({
                    code: 'custom',
                    message:
                        'The template must include the {{code}} placeholder.',
                });
            }
        });
    return schema;
}

/**
 * The schema for a custom login email template.
 */
export const LOGIN_EMAIL_TEMPLATE_SCHEMA = z.object({
    subject: templateString(MAX_LOGIN_EMAIL_SUBJECT_LENGTH, false)
        .refine((value) => !/[\r\n]/.test(value), {
            message: 'The subject must not contain line breaks.',
        })
        .describe('The subject of the login email.'),
    text: templateString(MAX_LOGIN_EMAIL_TEXT_LENGTH, true).describe(
        'The plain-text body of the login email. Must include {{code}}.'
    ),
    html: templateString(MAX_LOGIN_EMAIL_HTML_LENGTH, true)
        .nullable()
        .optional()
        .describe(
            'The HTML body of the login email. Must include {{code}}. If omitted, only the plain-text body is sent. Placeholder values are HTML-escaped.'
        ),
});

export type LoginEmailTemplate = z.infer<typeof LOGIN_EMAIL_TEMPLATE_SCHEMA>;

/**
 * The values that can be inserted into a login email template.
 */
export type LoginEmailData = Record<LoginEmailPlaceholder, string>;

/**
 * A rendered email.
 */
export interface RenderedLoginEmail {
    subject: string;
    text: string;
    html?: string;
}

/**
 * Escapes the given string so that it can be safely inserted into HTML.
 * @param value The value to escape.
 */
export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function render(
    template: string,
    data: LoginEmailData,
    escape: (value: string) => string
): string {
    return template.replace(PLACEHOLDER_REGEX, (match, name: string) => {
        if (!isKnownPlaceholder(name)) {
            return match;
        }
        return escape(data[name] ?? '');
    });
}

/**
 * Renders the given login email template with the given data.
 * Values are HTML-escaped in the HTML body, and line breaks are removed from the subject.
 * @param template The template to render.
 * @param data The data to insert.
 */
export function renderLoginEmail(
    template: LoginEmailTemplate,
    data: LoginEmailData
): RenderedLoginEmail {
    const result: RenderedLoginEmail = {
        subject: render(template.subject, data, (v) =>
            v.replace(/[\r\n]+/g, ' ')
        ),
        text: render(template.text, data, (v) => v),
    };
    if (template.html) {
        result.html = render(template.html, data, escapeHtml);
    }
    return result;
}
