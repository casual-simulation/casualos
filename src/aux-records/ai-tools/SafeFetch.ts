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
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isPublicIpAddress } from '../proxy/IpAddressUtils';
import { createPinnedLookup } from '../proxy/HttpProxyInterface';

/**
 * How long one fetch, including redirects, may take.
 */
export const DEFAULT_SAFE_GET_TIMEOUT_MS = 10_000;

/**
 * The maximum response body size, in bytes.
 */
export const DEFAULT_SAFE_GET_MAX_BYTES = 1_000_000;

/**
 * The maximum number of redirects to follow.
 */
export const DEFAULT_SAFE_GET_MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_ADDRESS_MESSAGE =
    'Fetching private, loopback, link-local, or metadata addresses is not allowed.';

/**
 * An IP address that a connection may be pinned to.
 */
export interface ResolvedSocketAddress {
    /**
     * The IP address.
     */
    address: string;

    /**
     * 4 for IPv4 and 6 for IPv6.
     */
    family: number;
}

/**
 * Resolves a hostname to the addresses a fetch may use.
 */
export type DnsLookup = (hostname: string) => Promise<ResolvedSocketAddress[]>;

/**
 * One HTTP request after the target address has been checked.
 */
export interface SafeGetRequest {
    /**
     * The URL to request. The connection must use {@link addresses}, not a fresh DNS lookup.
     */
    url: URL;

    /**
     * Request headers.
     */
    headers: Record<string, string>;

    /**
     * The request timeout, in milliseconds.
     */
    timeoutMs: number;

    /**
     * The maximum response body size, in bytes.
     */
    maxBytes: number;

    /**
     * The public addresses the connection is pinned to.
     */
    addresses: ResolvedSocketAddress[];

    /**
     * Aborted when the fetch times out or the caller cancels it.
     */
    signal: AbortSignal;
}

/**
 * The raw response from {@link SafeGetTransport}.
 */
export interface SafeGetResponse {
    /**
     * The HTTP status code.
     */
    statusCode: number;

    /**
     * Response headers. Names should be lowercase.
     */
    headers: Record<string, string | string[] | undefined>;

    /**
     * The response body.
     */
    body: Buffer;
}

/**
 * Sends one GET after SSRF checks have passed.
 */
export type SafeGetTransport = (
    request: SafeGetRequest
) => Promise<SafeGetResponse>;

/**
 * Options for {@link safeGet}.
 */
export interface SafeGetOptions {
    /**
     * How long the fetch may take, including redirects.
     */
    timeoutMs?: number;

    /**
     * The maximum response body size, in bytes.
     */
    maxBytes?: number;

    /**
     * The maximum number of redirects to follow.
     */
    maxRedirects?: number;

    /**
     * Cancelled when the caller aborts the chat request.
     */
    signal?: AbortSignal;

    /**
     * DNS lookup used to test each host. Defaults to the system resolver.
     */
    lookup?: DnsLookup;

    /**
     * The HTTP implementation. Defaults to Node's http and https clients,
     * with the connection pinned to the addresses that passed the SSRF check.
     */
    transport?: SafeGetTransport;

    /**
     * The User-Agent header.
     */
    userAgent?: string;
}

/**
 * A successful fetch.
 */
export interface SafeGetSuccess {
    ok: true;

    /**
     * The final URL, after redirects.
     */
    url: string;

    /**
     * The HTTP status code.
     */
    statusCode: number;

    /**
     * The response Content-Type, or an empty string when it is missing.
     */
    contentType: string;

    /**
     * The response body.
     */
    body: Buffer;
}

/**
 * A fetch that was refused or failed.
 */
export interface SafeGetFailure {
    ok: false;

    /**
     * A short description that is safe to show to a model.
     */
    error: string;
}

export type SafeGetResult = SafeGetSuccess | SafeGetFailure;

/**
 * Fetches a URL with GET and refuses targets that could reach the private network.
 *
 * Only http and https are allowed. The hostname is resolved and every address
 * must be public. Connections are pinned to those addresses. Each redirect is
 * checked again, including redirects to literal private, loopback, link-local,
 * and metadata addresses.
 *
 * @param input The URL to fetch.
 * @param options Timeouts, size limits, and test doubles.
 */
export async function safeGet(
    input: string,
    options: SafeGetOptions = {}
): Promise<SafeGetResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_SAFE_GET_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_SAFE_GET_MAX_BYTES;
    const maxRedirects = options.maxRedirects ?? DEFAULT_SAFE_GET_MAX_REDIRECTS;
    const lookup = options.lookup ?? defaultLookup;
    const transport = options.transport ?? defaultTransport;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;

    let current: URL;
    try {
        current = new URL(input);
    } catch {
        return { ok: false, error: 'The URL is not valid.' };
    }

    let redirects = 0;
    while (true) {
        if (signal.aborted) {
            return abortResult(signal, timeoutSignal, options.signal);
        }

        const unsafe = unsafeUrlReason(current);
        if (unsafe) {
            return { ok: false, error: unsafe };
        }

        const addresses = await resolvePublicAddresses(current, lookup);
        if (addresses.ok === false) {
            return addresses;
        }

        let response: SafeGetResponse;
        try {
            response = await Promise.race([
                transport({
                    url: current,
                    headers: {
                        accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.1',
                        'user-agent':
                            options.userAgent ??
                            'CasualOS AI tools (fetch_url)',
                    },
                    timeoutMs,
                    maxBytes,
                    addresses: addresses.addresses,
                    signal,
                }),
                rejectWhenAborted(signal),
            ]);
        } catch (err) {
            if (signal.aborted) {
                return abortResult(signal, timeoutSignal, options.signal);
            }
            const message = err instanceof Error ? err.message : '';
            if (/exceeded/i.test(message) || /too large/i.test(message)) {
                return {
                    ok: false,
                    error: `The response was larger than ${maxBytes} bytes.`,
                };
            }
            return { ok: false, error: 'The request failed.' };
        }

        if (response.body.length > maxBytes) {
            return {
                ok: false,
                error: `The response was larger than ${maxBytes} bytes.`,
            };
        }

        if (REDIRECT_STATUSES.has(response.statusCode)) {
            if (redirects >= maxRedirects) {
                return {
                    ok: false,
                    error: `Stopped after ${maxRedirects} redirects.`,
                };
            }
            const location = headerValue(response.headers, 'location');
            if (!location) {
                return {
                    ok: false,
                    error: 'The server redirected without a location.',
                };
            }
            let next: URL;
            try {
                next = new URL(location, current);
            } catch {
                return { ok: false, error: 'The redirect URL is not valid.' };
            }
            current = next;
            redirects += 1;
            continue;
        }

        return {
            ok: true,
            url: current.toString(),
            statusCode: response.statusCode,
            contentType: headerValue(response.headers, 'content-type') ?? '',
            body: response.body,
        };
    }
}

function rejectWhenAborted(signal: AbortSignal): Promise<never> {
    if (signal.aborted) {
        return Promise.reject(
            signal.reason ?? new Error('The request was cancelled.')
        );
    }
    return new Promise((_, reject) => {
        signal.addEventListener(
            'abort',
            () => {
                reject(
                    signal.reason ?? new Error('The request was cancelled.')
                );
            },
            { once: true }
        );
    });
}

function abortResult(
    signal: AbortSignal,
    timeoutSignal: AbortSignal,
    parent: AbortSignal | undefined
): SafeGetFailure {
    if (timeoutSignal.aborted) {
        return { ok: false, error: 'The request timed out.' };
    }
    if (parent?.aborted || signal.aborted) {
        return { ok: false, error: 'The request was cancelled.' };
    }
    return { ok: false, error: 'The request failed.' };
}

/**
 * Returns an error message when the URL must not be fetched.
 *
 * Returns null when the URL still needs a DNS check.
 *
 * @param url The candidate URL.
 */
export function unsafeUrlReason(url: URL): string | null {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return 'Only http and https URLs can be fetched.';
    }
    if (url.username || url.password) {
        return 'URLs with a username or password are not allowed.';
    }

    const hostname = hostnameOf(url);
    if (!hostname) {
        return 'The URL has no host.';
    }
    if (isBlockedHostname(hostname)) {
        return BLOCKED_ADDRESS_MESSAGE;
    }
    return blockedIpLiteralReason(hostname);
}

async function resolvePublicAddresses(
    url: URL,
    lookup: DnsLookup
): Promise<{ ok: true; addresses: ResolvedSocketAddress[] } | SafeGetFailure> {
    const hostname = hostnameOf(url);
    if (isIpLiteral(hostname)) {
        if (!isPublicIpAddress(hostname)) {
            return { ok: false, error: BLOCKED_ADDRESS_MESSAGE };
        }
        return {
            ok: true,
            addresses: [
                {
                    address: hostname,
                    family: hostname.includes(':') ? 6 : 4,
                },
            ],
        };
    }

    let addresses: ResolvedSocketAddress[];
    try {
        addresses = await lookup(hostname);
    } catch (err) {
        console.error(`[SafeFetch] Unable to resolve host (${hostname}):`, err);
        return { ok: false, error: 'Could not resolve the host.' };
    }

    if (!addresses || addresses.length === 0) {
        return { ok: false, error: 'Could not resolve the host.' };
    }

    // Every address has to be public. A mix of public and private addresses
    // can be used to slip a request onto the internal network.
    for (const entry of addresses) {
        if (!entry.address || !isPublicIpAddress(entry.address)) {
            return { ok: false, error: BLOCKED_ADDRESS_MESSAGE };
        }
    }

    return {
        ok: true,
        addresses: addresses.map((entry) => ({
            address: entry.address,
            family: entry.family === 6 ? 6 : 4,
        })),
    };
}

function hostnameOf(url: URL): string {
    const host = url.hostname.toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
        return host.slice(1, -1);
    }
    return host;
}

function isBlockedHostname(hostname: string): boolean {
    const host = hostname.replace(/\.$/, '');
    if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
    ) {
        return true;
    }
    if (
        host === 'metadata.google.internal' ||
        host === 'metadata.goog' ||
        host === 'kubernetes.default' ||
        host.startsWith('kubernetes.default.')
    ) {
        return true;
    }
    return false;
}

function blockedIpLiteralReason(hostname: string): string | null {
    if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
        return BLOCKED_ADDRESS_MESSAGE;
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
        const ambiguous = hostname
            .split('.')
            .some((part) => part.length > 1 && part.startsWith('0'));
        if (ambiguous || !isPublicIpAddress(hostname)) {
            return BLOCKED_ADDRESS_MESSAGE;
        }
    }
    if (hostname.includes(':') && !isPublicIpAddress(hostname)) {
        return BLOCKED_ADDRESS_MESSAGE;
    }
    return null;
}

function isIpLiteral(hostname: string): boolean {
    return (
        /^\d+\.\d+\.\d+\.\d+$/.test(hostname) ||
        (hostname.includes(':') && isPublicIpAddress(hostname)) ||
        hostname === '::1' ||
        hostname === '::'
    );
}

function headerValue(
    headers: Record<string, string | string[] | undefined>,
    name: string
): string | undefined {
    const direct = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(direct)) {
        return direct[0];
    }
    if (typeof direct === 'string') {
        return direct;
    }
    const found = Object.keys(headers).find(
        (key) => key.toLowerCase() === name.toLowerCase()
    );
    if (!found) {
        return undefined;
    }
    const value = headers[found];
    return Array.isArray(value) ? value[0] : value;
}

async function defaultLookup(
    hostname: string
): Promise<ResolvedSocketAddress[]> {
    const results = await dns.promises.lookup(hostname, {
        all: true,
        verbatim: true,
    });
    return results.map((entry) => ({
        address: entry.address,
        family: entry.family === 6 ? 6 : 4,
    }));
}

async function defaultTransport(
    request: SafeGetRequest
): Promise<SafeGetResponse> {
    const lib = request.url.protocol === 'https:' ? https : http;
    const agent = new lib.Agent({ keepAlive: false });
    try {
        return await new Promise<SafeGetResponse>((resolve, reject) => {
            const req = lib.request(
                {
                    protocol: request.url.protocol,
                    hostname: request.url.hostname,
                    port: request.url.port || undefined,
                    method: 'GET',
                    path: `${request.url.pathname}${request.url.search}`,
                    headers: request.headers,
                    timeout: request.timeoutMs,
                    signal: request.signal,
                    agent,
                    servername: request.url.hostname,
                    lookup: createPinnedLookup(request.addresses),
                },
                (response) => {
                    const statusCode = response.statusCode ?? 0;
                    if (REDIRECT_STATUSES.has(statusCode)) {
                        response.resume();
                        resolve({
                            statusCode,
                            headers: response.headers,
                            body: Buffer.alloc(0),
                        });
                        return;
                    }

                    const chunks: Buffer[] = [];
                    let size = 0;
                    response.on('data', (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > request.maxBytes) {
                            response.destroy();
                            req.destroy();
                            reject(
                                new Error(
                                    `Response exceeded ${request.maxBytes} bytes.`
                                )
                            );
                            return;
                        }
                        chunks.push(chunk);
                    });
                    response.on('end', () => {
                        resolve({
                            statusCode,
                            headers: response.headers,
                            body: Buffer.concat(chunks),
                        });
                    });
                    response.on('error', reject);
                }
            );
            req.on('timeout', () => {
                req.destroy();
                reject(new Error('The request timed out.'));
            });
            req.on('error', reject);
            req.end();
        });
    } finally {
        agent.destroy();
    }
}
