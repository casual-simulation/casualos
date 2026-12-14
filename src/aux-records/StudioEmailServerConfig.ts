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
 * The ports that studios are allowed to use for their email servers.
 * Limiting the ports keeps the server from being used to connect to arbitrary services.
 */
export const ALLOWED_EMAIL_SERVER_PORTS = [25, 465, 587, 2525] as const;

const HOSTNAME_REGEX =
    /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

const noLineBreaks = (value: string) => !/[\r\n]/.test(value);

/**
 * The schema for the SMTP server that a studio uses to send its custom emails.
 */
export const STUDIO_EMAIL_SERVER_CONFIG = z.object({
    host: z
        .string()
        .min(1)
        .max(253)
        .regex(HOSTNAME_REGEX, {
            message:
                'The host must be a domain name (for example smtp.example.com).',
        })
        .describe('The hostname of the SMTP server.'),
    port: z
        .int()
        .refine(
            (port) =>
                (ALLOWED_EMAIL_SERVER_PORTS as readonly number[]).includes(
                    port
                ),
            {
                message: `The port must be one of ${ALLOWED_EMAIL_SERVER_PORTS.join(
                    ', '
                )}.`,
            }
        )
        .describe('The port of the SMTP server.'),
    secure: z
        .boolean()
        .describe(
            'Whether to connect with TLS from the start (usually port 465). If false, the connection must be upgraded with STARTTLS before logging in.'
        ),
    username: z
        .string()
        .min(1)
        .max(256)
        .refine(noLineBreaks, {
            message: 'The username must not contain line breaks.',
        })
        .describe('The username that is used to log in to the SMTP server.'),
    password: z
        .string()
        .min(1)
        .max(512)
        .describe(
            'The password that is used to log in to the SMTP server. It is never returned by the API.'
        ),
    fromAddress: z
        .email()
        .max(254)
        .describe('The email address that emails are sent from.'),
    fromName: z
        .string()
        .min(1)
        .max(128)
        .refine(noLineBreaks, {
            message: 'The display name must not contain line breaks.',
        })
        .nullable()
        .optional()
        .describe('The display name that emails are sent from.'),
});

/**
 * The SMTP server that a studio uses to send its custom emails.
 */
export type StudioEmailServerConfig = z.infer<
    typeof STUDIO_EMAIL_SERVER_CONFIG
>;

/**
 * The schema for updating a studio's email server.
 * The password can be omitted to keep the existing password.
 */
export const STUDIO_EMAIL_SERVER_CONFIG_INPUT =
    STUDIO_EMAIL_SERVER_CONFIG.extend({
        password: STUDIO_EMAIL_SERVER_CONFIG.shape.password
            .optional()
            .nullable()
            .describe(
                'The password that is used to log in to the SMTP server. If omitted, then the existing password is kept.'
            ),
    });

export type StudioEmailServerConfigInput = z.infer<
    typeof STUDIO_EMAIL_SERVER_CONFIG_INPUT
>;

/**
 * The email server info that can be returned to studio admins (everything except the password).
 */
export type StudioEmailServerInfo = Omit<StudioEmailServerConfig, 'password'>;
