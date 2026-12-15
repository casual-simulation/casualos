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
import type { ServerError } from '@casual-simulation/aux-common/Errors';
import type { StudioEmailServerConfig } from './StudioEmailServerConfig';

/**
 * A message that should be sent through a studio's own email server.
 */
export interface CustomEmailMessage {
    /**
     * The address that the email should be sent to.
     */
    to: string;

    /**
     * The subject of the email.
     */
    subject: string;

    /**
     * The plain-text body of the email.
     */
    text: string;

    /**
     * The HTML body of the email.
     * If omitted, only the plain-text body is sent.
     */
    html?: string;
}

export type SendCustomEmailResult =
    | SendCustomEmailSuccess
    | SendCustomEmailFailure;

export interface SendCustomEmailSuccess {
    success: true;
}

export interface SendCustomEmailFailure {
    success: false;

    /**
     * - `email_server_not_allowed`: The server's host resolves to an address that the server is not allowed to connect to (e.g. a private network address).
     * - `email_server_error`: The email server could not be reached or rejected the message.
     */
    errorCode: 'email_server_not_allowed' | 'email_server_error' | ServerError;
    errorMessage: string;
}

/**
 * Defines an interface for a service that can send emails through a studio's own (SMTP) email server.
 */
export interface CustomEmailSender {
    /**
     * Sends the given message through the given email server.
     * @param server The email server that the message should be sent through.
     * @param message The message that should be sent.
     */
    sendEmail(
        server: StudioEmailServerConfig,
        message: CustomEmailMessage
    ): Promise<SendCustomEmailResult>;
}
