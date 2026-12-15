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
import { getPublicKeyV1, keypairV1 } from '@casual-simulation/crypto';

/**
 * The minimum length of the passphrase that encrypts a service key's private key.
 */
export const MIN_SERVICE_KEY_PASSPHRASE_LENGTH = 16;

export interface GeneratedServiceKey {
    /**
     * The "vK1" keypair. Contains the private key (encrypted with the passphrase).
     * Store it in the service's secret store. Never give it to the CasualOS server.
     */
    keypair: string;

    /**
     * The "vPK1" public key. Put it in the CasualOS server config (serviceAccounts.keys[].publicKey).
     */
    publicKey: string;
}

/**
 * Validates the given passphrase for a service key.
 * Returns an error message if it is not acceptable, or null if it is.
 * @param passphrase The passphrase.
 */
export function validateServiceKeyPassphrase(
    passphrase: string | null | undefined
): string | null {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
        return 'A passphrase is required.';
    }
    if (passphrase.length < MIN_SERVICE_KEY_PASSPHRASE_LENGTH) {
        return `The passphrase must be at least ${MIN_SERVICE_KEY_PASSPHRASE_LENGTH} characters long.`;
    }
    return null;
}

/**
 * Generates a new ed25519 keypair that a backend service can use to sign service account requests.
 * @param passphrase The passphrase that the private key should be encrypted with.
 */
export function generateServiceKey(passphrase: string): GeneratedServiceKey {
    const error = validateServiceKeyPassphrase(passphrase);
    if (error) {
        throw new Error(error);
    }
    const keypair = keypairV1(passphrase);
    const publicKey = getPublicKeyV1(keypair);
    if (!publicKey) {
        throw new Error('Unable to get the public key of the new keypair.');
    }
    return { keypair, publicKey };
}

/**
 * Formats the instructions that are shown after a service key is generated.
 * @param key The generated key.
 * @param keyId The ID of the key.
 * @param serviceId The ID of the service.
 */
export function formatServiceKeyInstructions(
    key: GeneratedServiceKey,
    keyId: string,
    serviceId: string
): string {
    const configEntry = {
        keyId,
        serviceId,
        publicKey: key.publicKey,
    };
    return [
        "Service keypair (store this and the passphrase in the service's secret store, separately if possible; never give them to the CasualOS server):",
        '',
        key.keypair,
        '',
        'Public key:',
        '',
        key.publicKey,
        '',
        'Add this entry to serviceAccounts.keys in the CasualOS server config:',
        '',
        JSON.stringify(configEntry, null, 4),
    ].join('\n');
}
