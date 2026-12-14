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
    STUDIO_EMAIL_SERVER_CONFIG,
    STUDIO_EMAIL_SERVER_CONFIG_INPUT,
} from './StudioEmailServerConfig';

describe('STUDIO_EMAIL_SERVER_CONFIG', () => {
    const valid = {
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        username: 'user',
        password: 'password',
        fromAddress: 'login@example.com',
        fromName: 'My Studio',
    };

    it('should accept a valid config', () => {
        expect(STUDIO_EMAIL_SERVER_CONFIG.parse(valid)).toEqual(valid);
    });

    it('should allow omitting the display name', () => {
        const { fromName, ...rest } = valid;
        expect(STUDIO_EMAIL_SERVER_CONFIG.safeParse(rest).success).toBe(true);
    });

    it.each([25, 465, 587, 2525])('should allow port %s', (port) => {
        expect(
            STUDIO_EMAIL_SERVER_CONFIG.safeParse({ ...valid, port }).success
        ).toBe(true);
    });

    it.each([22, 80, 443, 6379, 0, 65536, 587.5])(
        'should reject port %s',
        (port) => {
            expect(
                STUDIO_EMAIL_SERVER_CONFIG.safeParse({ ...valid, port }).success
            ).toBe(false);
        }
    );

    it.each([
        '127.0.0.1',
        '169.254.169.254',
        'localhost',
        '[::1]',
        'smtp.example.com:25',
        'http://smtp.example.com',
        '-bad.example.com',
        'smtp.example.com\r\nRCPT TO:x',
        '',
    ])('should reject the host %j', (host) => {
        expect(
            STUDIO_EMAIL_SERVER_CONFIG.safeParse({ ...valid, host }).success
        ).toBe(false);
    });

    it.each([
        ['fromAddress', 'not an email'],
        ['fromName', 'Name\r\nBcc: x@example.com'],
        ['username', 'user\nname'],
        ['password', ''],
        ['fromName', 'a'.repeat(129)],
    ])('should reject an invalid %s (%j)', (field, value) => {
        expect(
            STUDIO_EMAIL_SERVER_CONFIG.safeParse({ ...valid, [field]: value })
                .success
        ).toBe(false);
    });
});

describe('STUDIO_EMAIL_SERVER_CONFIG_INPUT', () => {
    it('should allow omitting the password', () => {
        expect(
            STUDIO_EMAIL_SERVER_CONFIG_INPUT.safeParse({
                host: 'smtp.example.com',
                port: 465,
                secure: true,
                username: 'user',
                fromAddress: 'login@example.com',
            }).success
        ).toBe(true);
    });
});
