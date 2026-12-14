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
import type { IncomingMessage } from 'http';
import express from 'express';
import type { TrustProxyFunction } from './ClientIpAddress';
import { getClientIpAddress } from './ClientIpAddress';

function request(
    remoteAddress: string | undefined,
    forwardedFor?: string | string[]
): IncomingMessage {
    return {
        socket: { remoteAddress },
        headers:
            forwardedFor === undefined
                ? {}
                : { 'x-forwarded-for': forwardedFor },
    } as unknown as IncomingMessage;
}

function expressTrust(value: string | boolean | number): TrustProxyFunction {
    const app = express();
    app.set('trust proxy', value);
    return app.get('trust proxy fn');
}

describe('getClientIpAddress()', () => {
    it('should return the socket address when there is no trust function', () => {
        expect(
            getClientIpAddress(request('10.42.0.187', '1.2.3.4'), null)
        ).toBe('10.42.0.187');
        expect(
            getClientIpAddress(request('10.42.0.187', '1.2.3.4'), undefined)
        ).toBe('10.42.0.187');
    });

    it('should return the socket address when there is no X-Forwarded-For header', () => {
        expect(getClientIpAddress(request('10.42.0.187'), () => true)).toBe(
            '10.42.0.187'
        );
    });

    it('should return undefined when the socket has no address', () => {
        expect(
            getClientIpAddress(request(undefined, '1.2.3.4'), () => true)
        ).toBeUndefined();
    });

    it('should ignore the X-Forwarded-For header when the socket address is not trusted', () => {
        expect(
            getClientIpAddress(request('5.6.7.8', '1.2.3.4'), () => false)
        ).toBe('5.6.7.8');
    });

    it('should return the forwarded address when the socket address is trusted', () => {
        const trust: TrustProxyFunction = (address) =>
            address === '10.42.0.187';
        expect(
            getClientIpAddress(request('10.42.0.187', '1.2.3.4'), trust)
        ).toBe('1.2.3.4');
    });

    it('should stop at the first untrusted address', () => {
        const trust: TrustProxyFunction = (address) =>
            address.startsWith('10.');
        expect(
            getClientIpAddress(
                request('10.42.0.187', 'spoofed, 1.2.3.4, 10.43.0.5'),
                trust
            )
        ).toBe('1.2.3.4');
    });

    it('should return the farthest address when every proxy is trusted', () => {
        expect(
            getClientIpAddress(
                request('10.42.0.187', '1.2.3.4, 10.43.0.5'),
                () => true
            )
        ).toBe('1.2.3.4');
    });

    it('should pass the hop number to the trust function', () => {
        const hops: [string, number][] = [];
        getClientIpAddress(
            request('10.42.0.187', 'a, b, c'),
            (address, hop) => {
                hops.push([address, hop]);
                return true;
            }
        );
        expect(hops).toEqual([
            ['10.42.0.187', 0],
            ['c', 1],
            ['b', 2],
        ]);
    });

    it('should support multiple X-Forwarded-For headers', () => {
        expect(
            getClientIpAddress(
                request('10.42.0.187', ['1.2.3.4', '10.43.0.5']),
                (address) => address.startsWith('10.')
            )
        ).toBe('1.2.3.4');
    });

    describe('express trust proxy', () => {
        it('should return the same address as express for a trusted subnet', () => {
            const trust = expressTrust('10.42.0.0/16,10.43.0.0/16');
            expect(
                getClientIpAddress(
                    request('::ffff:10.42.0.187', '1.2.3.4'),
                    trust
                )
            ).toBe('1.2.3.4');
        });

        it('should not trust addresses outside the subnet', () => {
            const trust = expressTrust('10.42.0.0/16');
            expect(
                getClientIpAddress(request('5.6.7.8', '1.2.3.4'), trust)
            ).toBe('5.6.7.8');
        });

        it('should return the socket address when trust proxy is not set', () => {
            const app = express();
            expect(
                getClientIpAddress(
                    request('10.42.0.187', '1.2.3.4'),
                    app.get('trust proxy fn')
                )
            ).toBe('10.42.0.187');
        });
    });
});
