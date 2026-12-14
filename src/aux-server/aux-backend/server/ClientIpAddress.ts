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

/**
 * Decides whether the given address is a trusted proxy.
 * This is the same shape as the function that express.js compiles from its "trust proxy" setting,
 * which is available from `app.get('trust proxy fn')`.
 *
 * @param address The address to check.
 * @param hop The number of hops away from the server that the address is. 0 is the address of the socket.
 */
export type TrustProxyFunction = (address: string, hop: number) => boolean;

/**
 * Gets the IP address of the client that made the given request.
 *
 * Works the same way as express.js `req.ip`, so it can be used for requests that don't go through express,
 * such as websocket upgrade requests.
 * It starts with the socket address and walks back through the X-Forwarded-For header for as long as
 * the addresses are trusted proxies. The first address that is not trusted is the client address.
 *
 * @param request The request.
 * @param trust The function that decides whether an address is a trusted proxy. If omitted, no proxies are trusted.
 */
export function getClientIpAddress(
    request: IncomingMessage,
    trust: TrustProxyFunction | null | undefined
): string | undefined {
    const socketAddress = request.socket?.remoteAddress;
    if (!trust || !socketAddress) {
        return socketAddress;
    }

    const header = request.headers['x-forwarded-for'];
    const headerValue = Array.isArray(header) ? header.join(',') : header;
    const forwarded = (headerValue ?? '')
        .split(',')
        .map((address) => address.trim())
        .filter((address) => address.length > 0)
        .reverse();

    // The socket address first, then each forwarded address, from closest to farthest away.
    const addresses = [socketAddress, ...forwarded];
    for (let hop = 0; hop < addresses.length - 1; hop++) {
        if (!trust(addresses[hop], hop)) {
            return addresses[hop];
        }
    }

    return addresses[addresses.length - 1];
}
