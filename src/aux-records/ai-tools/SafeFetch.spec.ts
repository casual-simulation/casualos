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
import type { DnsLookup, SafeGetTransport } from './SafeFetch';
import { safeGet } from './SafeFetch';

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];

function lookupFor(
    addresses: Record<string, { address: string; family: number }[]>
): DnsLookup {
    return async (hostname) => {
        const found = addresses[hostname];
        if (!found) {
            throw new Error(`ENOTFOUND ${hostname}`);
        }
        return found;
    };
}

function okTransport(
    body: string,
    contentType = 'text/plain'
): SafeGetTransport {
    return async (request) => ({
        statusCode: 200,
        headers: { 'content-type': contentType },
        body: Buffer.from(body),
    });
}

describe('safeGet', () => {
    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {
            // DNS failures are asserted through the result.
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('returns the body when every resolved address is public', async () => {
        const transport = jest.fn(okTransport('hello'));
        const result = await safeGet('https://example.com/a', {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport,
        });

        expect(result).toMatchObject({
            ok: true,
            statusCode: 200,
            body: Buffer.from('hello'),
        });
        expect(transport).toHaveBeenCalledWith(
            expect.objectContaining({
                addresses: PUBLIC,
            })
        );
    });

    it.each([
        ['http://127.0.0.1/secret', 'loopback'],
        ['http://10.1.2.3/', 'private'],
        ['http://192.168.1.1/', 'private'],
        ['http://169.254.169.254/latest/meta-data', 'metadata'],
        ['http://[::1]/', 'ipv6 loopback'],
        ['http://[fe80::1]/', 'link local'],
        ['http://localhost/admin', 'localhost name'],
        ['http://metadata.google.internal/', 'metadata name'],
        ['ftp://example.com/file', 'scheme'],
        ['http://user:pass@example.com/', 'credentials'],
        ['http://0177.0.0.1/', 'octal ipv4'],
        ['http://2130706433/', 'decimal ipv4'],
    ])('refuses %s (%s)', async (url) => {
        const transport = jest.fn(okTransport('nope'));
        const result = await safeGet(url, {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport,
        });

        expect(result.ok).toBe(false);
        if (result.ok === false) {
            expect(result.error.length).toBeGreaterThan(0);
        }
        expect(transport).not.toHaveBeenCalled();
    });

    it('refuses a hostname that resolves to a private or metadata address', async () => {
        const transport = jest.fn(okTransport('nope'));
        const result = await safeGet('https://rebind.example/', {
            lookup: lookupFor({
                'rebind.example': [{ address: '169.254.169.254', family: 4 }],
            }),
            transport,
        });

        expect(result).toMatchObject({
            ok: false,
            error: expect.stringContaining('not allowed'),
        });
        expect(transport).not.toHaveBeenCalled();
    });

    it('refuses a hostname that resolves to a mix of public and private addresses', async () => {
        const transport = jest.fn(okTransport('nope'));
        const result = await safeGet('https://mixed.example/', {
            lookup: lookupFor({
                'mixed.example': [
                    { address: '93.184.216.34', family: 4 },
                    { address: '10.0.0.8', family: 4 },
                ],
            }),
            transport,
        });

        expect(result.ok).toBe(false);
        expect(transport).not.toHaveBeenCalled();
    });

    it('checks each redirect, including a redirect to a metadata address', async () => {
        const transport = jest.fn(async (request) => {
            if (request.url.hostname === 'example.com') {
                return {
                    statusCode: 302,
                    headers: {
                        location: 'http://169.254.169.254/latest/meta-data',
                    },
                    body: Buffer.alloc(0),
                };
            }
            throw new Error(`unexpected host ${request.url.hostname}`);
        });

        const result = await safeGet('https://example.com/start', {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport,
        });

        expect(result).toMatchObject({
            ok: false,
            error: expect.stringContaining('not allowed'),
        });
        expect(transport).toHaveBeenCalledTimes(1);
    });

    it('checks DNS again after a redirect', async () => {
        const transport = jest.fn(async (request) => {
            if (request.url.hostname === 'example.com') {
                return {
                    statusCode: 302,
                    headers: { location: 'https://internal.example/secret' },
                    body: Buffer.alloc(0),
                };
            }
            return {
                statusCode: 200,
                headers: { 'content-type': 'text/plain' },
                body: Buffer.from('should not be read'),
            };
        });

        const result = await safeGet('https://example.com/start', {
            lookup: lookupFor({
                'example.com': PUBLIC,
                'internal.example': [{ address: '192.168.0.5', family: 4 }],
            }),
            transport,
        });

        expect(result.ok).toBe(false);
        expect(transport).toHaveBeenCalledTimes(1);
    });

    it('stops after the redirect cap', async () => {
        const transport = jest.fn(
            async () =>
                ({
                    statusCode: 302,
                    headers: { location: 'https://example.com/again' },
                    body: Buffer.alloc(0),
                } as const)
        );

        const result = await safeGet('https://example.com/start', {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport,
            maxRedirects: 2,
        });

        expect(result).toMatchObject({
            ok: false,
            error: expect.stringContaining('2 redirects'),
        });
        expect(transport).toHaveBeenCalledTimes(3);
    });

    it('rejects a response larger than the size limit', async () => {
        const result = await safeGet('https://example.com/big', {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport: async () => ({
                statusCode: 200,
                headers: { 'content-type': 'text/plain' },
                body: Buffer.alloc(50),
            }),
            maxBytes: 20,
        });

        expect(result).toMatchObject({
            ok: false,
            error: expect.stringContaining('larger than 20'),
        });
    });

    it('times out when the transport does not finish', async () => {
        const result = await safeGet('https://example.com/slow', {
            lookup: lookupFor({ 'example.com': PUBLIC }),
            transport: () =>
                new Promise(() => {
                    // Never settles. safeGet must stop on its own timeout.
                }),
            timeoutMs: 30,
        });

        expect(result).toEqual({
            ok: false,
            error: 'The request timed out.',
        });
    });
});
