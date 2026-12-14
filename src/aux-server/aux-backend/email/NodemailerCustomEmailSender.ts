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
import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createTransport as nodemailerCreateTransport } from 'nodemailer';
import type {
    CustomEmailMessage,
    CustomEmailSender,
    SendCustomEmailResult,
} from '@casual-simulation/aux-records/CustomEmailSender';
import type { StudioEmailServerConfig } from '@casual-simulation/aux-records/StudioEmailServerConfig';

/**
 * Address ranges that studio email servers are not allowed to resolve to.
 * This keeps studios from using their email server settings to reach internal services
 * (for example the cloud metadata service, databases, or other servers on the private network).
 */
const [BLOCKED_IPV4_ADDRESSES, BLOCKED_IPV6_ADDRESSES] = (() => {
    // Separate lists are used because a BlockList matches IPv4 addresses against IPv4-mapped IPv6 subnets.
    const v4List = new BlockList();
    const v6List = new BlockList();
    const v4: [string, number][] = [
        ['0.0.0.0', 8],
        ['10.0.0.0', 8],
        ['100.64.0.0', 10],
        ['127.0.0.0', 8],
        ['169.254.0.0', 16],
        ['172.16.0.0', 12],
        ['192.0.0.0', 24],
        ['192.0.2.0', 24],
        ['192.88.99.0', 24],
        ['192.168.0.0', 16],
        ['198.18.0.0', 15],
        ['198.51.100.0', 24],
        ['203.0.113.0', 24],
        ['224.0.0.0', 4],
        ['240.0.0.0', 4],
    ];
    for (let [address, prefix] of v4) {
        v4List.addSubnet(address, prefix, 'ipv4');
    }
    const v6: [string, number][] = [
        ['::', 128],
        ['::1', 128],
        // IPv4-mapped and IPv4-translated addresses could point to blocked IPv4 addresses.
        ['::ffff:0:0', 96],
        ['64:ff9b::', 96],
        ['64:ff9b:1::', 48],
        ['100::', 64],
        ['2001:db8::', 32],
        ['2002::', 16],
        ['fc00::', 7],
        ['fe80::', 10],
        ['fec0::', 10],
        ['ff00::', 8],
    ];
    for (let [address, prefix] of v6) {
        v6List.addSubnet(address, prefix, 'ipv6');
    }
    return [v4List, v6List];
})();

/**
 * Determines whether the given IP address is a public address that studio email servers are allowed to use.
 * @param address The IP address.
 */
export function isAllowedEmailServerAddress(address: string): boolean {
    const version = isIP(address);
    if (version === 4) {
        return !BLOCKED_IPV4_ADDRESSES.check(address, 'ipv4');
    } else if (version === 6) {
        return !BLOCKED_IPV6_ADDRESSES.check(address, 'ipv6');
    }
    return false;
}

export type LookupFunction = (
    hostname: string
) => Promise<{ address: string; family: number }[]>;

export type CreateTransportFunction = (options: any) => {
    sendMail(message: any): Promise<unknown>;
    close?(): void;
};

export interface NodemailerCustomEmailSenderOptions {
    /**
     * Whether email servers are allowed to resolve to private, loopback, and other non-public addresses.
     * Only enable this for local development. Defaults to false.
     */
    allowPrivateAddresses?: boolean;

    /**
     * The number of miliseconds to wait for each step of the SMTP connection. Defaults to 10 seconds.
     */
    timeoutMs?: number;

    /**
     * The function that is used to resolve hostnames. Defaults to dns.lookup(). Used for testing.
     */
    lookup?: LookupFunction;

    /**
     * The function that is used to create nodemailer transports. Used for testing.
     */
    createTransport?: CreateTransportFunction;
}

/**
 * Defines a custom email sender that sends emails through studios' own SMTP servers with nodemailer.
 */
export class NodemailerCustomEmailSender implements CustomEmailSender {
    private _allowPrivateAddresses: boolean;
    private _timeoutMs: number;
    private _lookup: LookupFunction;
    private _createTransport: CreateTransportFunction;

    constructor(options: NodemailerCustomEmailSenderOptions = {}) {
        this._allowPrivateAddresses = options.allowPrivateAddresses ?? false;
        this._timeoutMs = options.timeoutMs ?? 10_000;
        this._lookup =
            options.lookup ??
            ((hostname) => dnsLookup(hostname, { all: true, verbatim: true }));
        this._createTransport =
            options.createTransport ??
            (nodemailerCreateTransport as CreateTransportFunction);
    }

    async sendEmail(
        server: StudioEmailServerConfig,
        message: CustomEmailMessage
    ): Promise<SendCustomEmailResult> {
        let addresses: { address: string; family: number }[];
        try {
            addresses = await this._lookup(server.host);
        } catch (err) {
            console.error(
                `[NodemailerCustomEmailSender] Could not resolve email server host (${server.host}):`,
                err
            );
            return {
                success: false,
                errorCode: 'email_server_error',
                errorMessage: 'The email server host could not be resolved.',
            };
        }

        // Every address has to be allowed. Otherwise a host could mix public and private addresses.
        if (
            addresses.length <= 0 ||
            (!this._allowPrivateAddresses &&
                addresses.some((a) => !isAllowedEmailServerAddress(a.address)))
        ) {
            console.warn(
                `[NodemailerCustomEmailSender] Refusing to connect to email server host (${server.host}) because it resolves to a non-public address.`
            );
            return {
                success: false,
                errorCode: 'email_server_not_allowed',
                errorMessage:
                    'The email server host resolves to an address that is not allowed.',
            };
        }

        // Connect to the address that was checked so that the host can't resolve to a different address
        // between the check and the connection. The hostname is still used to verify the TLS certificate.
        const address = addresses[0].address;
        const transport = this._createTransport({
            host: address,
            port: server.port,
            secure: server.secure,
            requireTLS: !server.secure,
            auth: {
                user: server.username,
                pass: server.password,
            },
            tls: {
                servername: server.host,
                minVersion: 'TLSv1.2',
                rejectUnauthorized: true,
            },
            connectionTimeout: this._timeoutMs,
            greetingTimeout: this._timeoutMs,
            socketTimeout: this._timeoutMs * 2,
            disableFileAccess: true,
            disableUrlAccess: true,
        });

        try {
            await transport.sendMail({
                from: server.fromName
                    ? { name: server.fromName, address: server.fromAddress }
                    : server.fromAddress,
                to: message.to,
                subject: message.subject,
                text: message.text,
                ...(message.html ? { html: message.html } : {}),
            });
            return {
                success: true,
            };
        } catch (err) {
            console.error(
                `[NodemailerCustomEmailSender] Failed to send email through email server (${server.host}:${server.port}):`,
                err?.message ?? err
            );
            return {
                success: false,
                errorCode: 'email_server_error',
                errorMessage: 'The email server could not send the email.',
            };
        } finally {
            transport.close?.();
        }
    }
}
