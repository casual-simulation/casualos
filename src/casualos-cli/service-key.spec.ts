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
import {
    decodePublicKeyV1,
    decryptPrivateKeyV1,
    signWithPrivateKeyV1,
    verifyWithPublicKeyV1,
} from '@casual-simulation/crypto';
import {
    formatServiceKeyInstructions,
    generateServiceKey,
    validateServiceKeyPassphrase,
} from './service-key';

describe('generateServiceKey()', () => {
    const passphrase = 'a-very-long-passphrase';

    it('should generate a keypair and its public key', () => {
        const key = generateServiceKey(passphrase);

        expect(key.keypair.startsWith('vK1.')).toBe(true);
        expect(key.publicKey.startsWith('vPK1.')).toBe(true);
        expect(decodePublicKeyV1(key.publicKey).length).toBe(32);

        const secretKey = decryptPrivateKeyV1(key.keypair, passphrase);
        const data = new TextEncoder().encode('hello');
        const signature = signWithPrivateKeyV1(secretKey, data);
        expect(verifyWithPublicKeyV1(key.publicKey, signature, data)).toBe(
            true
        );
    });

    it('should not include the private key in the public key', () => {
        const key = generateServiceKey(passphrase);
        const privatePart = key.keypair.split('.')[2];
        expect(key.publicKey).not.toContain(privatePart);
    });

    it('should throw if the passphrase is too short', () => {
        expect(() => generateServiceKey('short')).toThrow();
    });
});

describe('validateServiceKeyPassphrase()', () => {
    it.each([
        [null, false],
        ['', false],
        ['short', false],
        ['0123456789abcdef', true],
    ])('%s should be valid: %s', (passphrase, valid) => {
        expect(validateServiceKeyPassphrase(passphrase) === null).toBe(valid);
    });
});

describe('formatServiceKeyInstructions()', () => {
    it('should include the keypair and a config entry', () => {
        const text = formatServiceKeyInstructions(
            { keypair: 'vK1.a.b', publicKey: 'vPK1.a' },
            'key1',
            'service1'
        );

        expect(text).toContain('vK1.a.b');
        expect(text).toContain(
            JSON.stringify(
                { keyId: 'key1', serviceId: 'service1', publicKey: 'vPK1.a' },
                null,
                4
            )
        );
    });
});
