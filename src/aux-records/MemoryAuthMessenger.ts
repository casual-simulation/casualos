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
import type { AddressType } from './AuthStore';
import type {
    AuthMessenger,
    SendCodeOptions,
    SendCodeResult,
} from './AuthMessenger';

export class MemoryAuthMessenger implements AuthMessenger {
    private _messages: {
        address: string;
        addressType: AddressType;
        code: string;
        options?: SendCodeOptions;
    }[] = [];

    get messages() {
        return this._messages;
    }

    async supportsAddressType(addressType: AddressType): Promise<boolean> {
        return true;
    }

    async sendCode(
        address: string,
        addressType: AddressType,
        code: string,
        options?: SendCodeOptions
    ): Promise<SendCodeResult> {
        this._messages.push({
            address,
            addressType,
            code,
            ...(options ? { options } : {}),
        });

        return {
            success: true,
        };
    }
}
