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
/**
 * The label that is included at the start of every signed service request.
 * It makes sure that signatures that were made for service requests cannot be confused with signatures that the same key made for something else.
 */
export const SERVICE_REQUEST_SIGNATURE_LABEL = 'casualos-service-request-v1';

/**
 * The HTTP header that contains the ID of the key that signed a service request.
 */
export const SERVICE_KEY_ID_HEADER = 'x-casualos-key-id';

/**
 * The HTTP header that contains the time (in miliseconds since the unix epoch) that a service request was signed at.
 */
export const SERVICE_TIMESTAMP_HEADER = 'x-casualos-timestamp';

/**
 * The HTTP header that contains the signature of a service request.
 */
export const SERVICE_SIGNATURE_HEADER = 'x-casualos-signature';

/**
 * The default amount of time that a signed request's timestamp may differ from the server's clock.
 */
export const DEFAULT_SERVICE_REQUEST_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * The default lifetime of a service account session.
 */
export const DEFAULT_SERVICE_ACCOUNT_SESSION_LIFETIME_MS = 60 * 60 * 1000; // 1 hour

/**
 * The maximum lifetime of a service account session.
 */
export const MAX_SERVICE_ACCOUNT_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * The signature information that was sent with a service request.
 */
export interface ServiceRequestSignature {
    /**
     * The value of the X-CasualOS-Key-Id header.
     */
    keyId: string | null | undefined;

    /**
     * The value of the X-CasualOS-Timestamp header.
     */
    timestamp: string | null | undefined;

    /**
     * The value of the X-CasualOS-Signature header.
     */
    signature: string | null | undefined;

    /**
     * The exact body of the HTTP request.
     */
    body: string | null | undefined;

    /**
     * The IP address that the request was made from.
     */
    ipAddress: string | null | undefined;
}

/**
 * The information that a service request signature covers.
 */
export interface ServiceRequestMessage {
    /**
     * The audience of the request. Must match the audience that the server is configured with.
     */
    audience: string;

    /**
     * The ID of the key that signs the request.
     */
    keyId: string;

    /**
     * The name of the procedure that is being called.
     */
    procedure: string;

    /**
     * The time that the request was signed at (as sent in the X-CasualOS-Timestamp header).
     */
    timestamp: string;

    /**
     * The exact body of the HTTP request.
     */
    body: string;
}

/**
 * Formats the message that should be signed for a service request.
 *
 * The message is the UTF-8 bytes of the following lines joined with "\n":
 * 1. The label (casualos-service-request-v1)
 * 2. The audience
 * 3. The key ID
 * 4. The procedure name
 * 5. The timestamp
 * 6. The raw request body
 *
 * @param message The information that should be signed.
 */
export function formatServiceRequestMessage(
    message: ServiceRequestMessage
): Uint8Array {
    const text = [
        SERVICE_REQUEST_SIGNATURE_LABEL,
        message.audience,
        message.keyId,
        message.procedure,
        message.timestamp,
        message.body,
    ].join('\n');
    return new TextEncoder().encode(text);
}

/**
 * Gets the service request signature from the given HTTP headers, body, and IP address.
 * @param headers The headers of the request. Header names must be lowercase.
 * @param body The exact body of the request.
 * @param ipAddress The IP address that the request was made from.
 */
export function getServiceRequestSignature(
    headers: Record<string, string | undefined> | null | undefined,
    body: string | null | undefined,
    ipAddress: string | null | undefined
): ServiceRequestSignature {
    return {
        keyId: headers?.[SERVICE_KEY_ID_HEADER] ?? null,
        timestamp: headers?.[SERVICE_TIMESTAMP_HEADER] ?? null,
        signature: headers?.[SERVICE_SIGNATURE_HEADER] ?? null,
        body: body ?? null,
        ipAddress: ipAddress ?? null,
    };
}

/**
 * Determines whether the given IP address matches one of the given IP addresses or CIDR ranges.
 * Supports IPv4 and IPv6. IPv4-mapped IPv6 addresses (e.g. "::ffff:1.2.3.4") are treated as IPv4 addresses.
 * @param ipAddress The IP address.
 * @param allowed The list of allowed IP addresses and CIDR ranges.
 */
export function isIpAddressAllowed(
    ipAddress: string | null | undefined,
    allowed: string[]
): boolean {
    const address = parseIpAddress(ipAddress);
    if (!address) {
        return false;
    }

    for (let entry of allowed) {
        const slash = entry.indexOf('/');
        const range = parseIpAddress(
            slash >= 0 ? entry.slice(0, slash) : entry
        );
        if (!range || range.length !== address.length) {
            continue;
        }
        const totalBits = range.length * 8;
        const prefix = slash >= 0 ? Number(entry.slice(slash + 1)) : totalBits;
        if (
            !Number.isInteger(prefix) ||
            prefix < 0 ||
            prefix > totalBits ||
            (slash >= 0 && !/^\d+$/.test(entry.slice(slash + 1)))
        ) {
            continue;
        }

        let matches = true;
        for (let bit = 0; bit < prefix; bit++) {
            const byte = bit >> 3;
            const mask = 0x80 >> (bit & 7);
            if ((address[byte] & mask) !== (range[byte] & mask)) {
                matches = false;
                break;
            }
        }
        if (matches) {
            return true;
        }
    }

    return false;
}

/**
 * Parses the given IPv4 or IPv6 address into its bytes.
 * IPv4-mapped IPv6 addresses are returned as 4 byte IPv4 addresses.
 * Returns null if the address is not valid.
 * @param ipAddress The address.
 */
export function parseIpAddress(
    ipAddress: string | null | undefined
): Uint8Array | null {
    if (typeof ipAddress !== 'string') {
        return null;
    }
    const value = ipAddress.trim();
    if (value.includes(':')) {
        const v6 = parseIpv6(value);
        if (!v6) {
            return null;
        }
        const isV4Mapped =
            v6.slice(0, 10).every((b) => b === 0) &&
            v6[10] === 0xff &&
            v6[11] === 0xff;
        return isV4Mapped ? v6.slice(12) : v6;
    }
    return parseIpv4(value);
}

function parseIpv4(value: string): Uint8Array | null {
    const parts = value.split('.');
    if (parts.length !== 4) {
        return null;
    }
    const bytes = new Uint8Array(4);
    for (let i = 0; i < 4; i++) {
        if (!/^\d{1,3}$/.test(parts[i])) {
            return null;
        }
        const n = Number(parts[i]);
        if (n > 255) {
            return null;
        }
        bytes[i] = n;
    }
    return bytes;
}

function parseIpv6(value: string): Uint8Array | null {
    // Remove zone index (e.g. fe80::1%eth0)
    const zone = value.indexOf('%');
    if (zone >= 0) {
        value = value.slice(0, zone);
    }

    let tail: Uint8Array | null = null;
    const lastColon = value.lastIndexOf(':');
    if (value.slice(lastColon + 1).includes('.')) {
        tail = parseIpv4(value.slice(lastColon + 1));
        if (!tail) {
            return null;
        }
        value = value.slice(0, lastColon + 1) + '0:0';
    }

    const doubleColon = value.indexOf('::');
    if (doubleColon >= 0 && value.indexOf('::', doubleColon + 1) >= 0) {
        return null;
    }

    let groups: string[];
    if (doubleColon >= 0) {
        const head = value.slice(0, doubleColon);
        const rest = value.slice(doubleColon + 2);
        const headGroups = head ? head.split(':') : [];
        const restGroups = rest ? rest.split(':') : [];
        const missing = 8 - headGroups.length - restGroups.length;
        if (missing < 1) {
            return null;
        }
        groups = [
            ...headGroups,
            ...new Array(missing).fill('0'),
            ...restGroups,
        ];
    } else {
        groups = value.split(':');
    }

    if (groups.length !== 8) {
        return null;
    }

    const bytes = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
        if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) {
            return null;
        }
        const n = parseInt(groups[i], 16);
        bytes[i * 2] = n >> 8;
        bytes[i * 2 + 1] = n & 0xff;
    }

    if (tail) {
        bytes.set(tail, 12);
    }

    return bytes;
}
