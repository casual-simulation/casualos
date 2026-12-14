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
import type {
    CustomEmailMessage,
    CustomEmailSender,
    SendCustomEmailResult,
} from './CustomEmailSender';
import type { StudioEmailServerConfig } from './StudioEmailServerConfig';

/**
 * Defines a custom email sender that keeps the sent emails in memory. Useful for tests.
 */
export class MemoryCustomEmailSender implements CustomEmailSender {
    private _emails: {
        server: StudioEmailServerConfig;
        message: CustomEmailMessage;
    }[] = [];

    /**
     * The result that the next calls to sendEmail() return. Defaults to success.
     */
    result: SendCustomEmailResult = { success: true };

    get emails() {
        return this._emails;
    }

    async sendEmail(
        server: StudioEmailServerConfig,
        message: CustomEmailMessage
    ): Promise<SendCustomEmailResult> {
        this._emails.push({ server, message });
        return this.result;
    }
}
