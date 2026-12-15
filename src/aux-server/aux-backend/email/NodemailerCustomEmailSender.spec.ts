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
    isAllowedEmailServerAddress,
    NodemailerCustomEmailSender,
} from './NodemailerCustomEmailSender';
import type { StudioEmailServerConfig } from '@casual-simulation/aux-records/StudioEmailServerConfig';

console.error = jest.fn();
console.warn = jest.fn();

describe('isAllowedEmailServerAddress()', () => {
    it.each([
        '8.8.8.8',
        '1.1.1.1',
        '203.0.114.1',
        '2607:f8b0:4004:c1b::1a',
        '2001:4860:4860::8888',
    ])('should allow the public address %s', (address) => {
        expect(isAllowedEmailServerAddress(address)).toBe(true);
    });

    it.each([
        '127.0.0.1',
        '127.1.2.3',
        '10.0.0.5',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '224.0.0.1',
        '255.255.255.255',
        '::',
        '::1',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '64:ff9b::a9fe:a9fe',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'ff02::1',
        'not an ip',
    ])('should block %s', (address) => {
        expect(isAllowedEmailServerAddress(address)).toBe(false);
    });
});

describe('NodemailerCustomEmailSender', () => {
    const server: StudioEmailServerConfig = {
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        username: 'user',
        password: 'password',
        fromAddress: 'login@example.com',
        fromName: 'My Studio',
    };

    const message = {
        to: 'test@example.com',
        subject: 'Subject',
        text: 'Code: 123456',
        html: '<p>Code: 123456</p>',
    };

    let lookup: jest.Mock;
    let sendMail: jest.Mock;
    let close: jest.Mock;
    let createTransport: jest.Mock;
    let sender: NodemailerCustomEmailSender;

    beforeEach(() => {
        lookup = jest.fn();
        sendMail = jest.fn().mockResolvedValue({ messageId: 'id' });
        close = jest.fn();
        createTransport = jest.fn().mockReturnValue({ sendMail, close });
        sender = new NodemailerCustomEmailSender({
            lookup,
            createTransport,
        });
    });

    it('should send the email through the resolved address with TLS required', async () => {
        lookup.mockResolvedValue([{ address: '203.0.114.10', family: 4 }]);

        const result = await sender.sendEmail(server, message);

        expect(result).toEqual({ success: true });
        expect(lookup).toHaveBeenCalledWith('smtp.example.com');
        expect(createTransport).toHaveBeenCalledWith({
            host: '203.0.114.10',
            port: 587,
            secure: false,
            requireTLS: true,
            auth: {
                user: 'user',
                pass: 'password',
            },
            tls: {
                servername: 'smtp.example.com',
                minVersion: 'TLSv1.2',
                rejectUnauthorized: true,
            },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 20000,
            disableFileAccess: true,
            disableUrlAccess: true,
        });
        expect(sendMail).toHaveBeenCalledWith({
            from: { name: 'My Studio', address: 'login@example.com' },
            to: 'test@example.com',
            subject: 'Subject',
            text: 'Code: 123456',
            html: '<p>Code: 123456</p>',
        });
        expect(close).toHaveBeenCalled();
    });

    it('should use implicit TLS when secure is true', async () => {
        lookup.mockResolvedValue([{ address: '203.0.114.10', family: 4 }]);

        await sender.sendEmail({ ...server, port: 465, secure: true }, message);

        expect(createTransport).toHaveBeenCalledWith(
            expect.objectContaining({
                port: 465,
                secure: true,
                requireTLS: false,
            })
        );
    });

    it('should send from just the address when there is no display name', async () => {
        lookup.mockResolvedValue([{ address: '203.0.114.10', family: 4 }]);

        await sender.sendEmail(
            { ...server, fromName: null },
            { to: 'test@example.com', subject: 'Subject', text: 'Code' }
        );

        expect(sendMail).toHaveBeenCalledWith({
            from: 'login@example.com',
            to: 'test@example.com',
            subject: 'Subject',
            text: 'Code',
        });
    });

    it.each([
        [[{ address: '127.0.0.1', family: 4 }]],
        [[{ address: '169.254.169.254', family: 4 }]],
        [
            [
                { address: '203.0.114.10', family: 4 },
                { address: '10.0.0.1', family: 4 },
            ],
        ],
        [[{ address: '::1', family: 6 }]],
        [[]],
    ])(
        'should refuse to connect when the host resolves to %j',
        async (addresses) => {
            lookup.mockResolvedValue(addresses);

            const result = await sender.sendEmail(server, message);

            expect(result).toEqual({
                success: false,
                errorCode: 'email_server_not_allowed',
                errorMessage:
                    'The email server host resolves to an address that is not allowed.',
            });
            expect(createTransport).not.toHaveBeenCalled();
        }
    );

    it('should allow private addresses when configured', async () => {
        sender = new NodemailerCustomEmailSender({
            lookup,
            createTransport,
            allowPrivateAddresses: true,
        });
        lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);

        const result = await sender.sendEmail(server, message);

        expect(result).toEqual({ success: true });
    });

    it('should return an error when the host cannot be resolved', async () => {
        lookup.mockRejectedValue(new Error('ENOTFOUND'));

        const result = await sender.sendEmail(server, message);

        expect(result).toEqual({
            success: false,
            errorCode: 'email_server_error',
            errorMessage: 'The email server host could not be resolved.',
        });
    });

    it('should return an error when sending fails', async () => {
        lookup.mockResolvedValue([{ address: '203.0.114.10', family: 4 }]);
        sendMail.mockRejectedValue(new Error('535 Authentication failed'));

        const result = await sender.sendEmail(server, message);

        expect(result).toEqual({
            success: false,
            errorCode: 'email_server_error',
            errorMessage: 'The email server could not send the email.',
        });
        expect(close).toHaveBeenCalled();
    });
});
