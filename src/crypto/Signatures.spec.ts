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
    keypair,
    sign,
    verify,
    getPublicKeyV1,
    decodePublicKeyV1,
    isPublicKeyV1,
    verifyWithPublicKeyV1,
    decryptPrivateKeyV1,
    signWithPrivateKeyV1,
} from './Signatures';
import { toByteArray, fromByteArray } from 'base64-js';

describe('Signatures', () => {
    describe('keypair()', () => {
        it('should return a v1 keypair encrypted with the given password', () => {
            const key = keypair('password');
            const sections = key.split('.');
            const version = sections[0];

            expect(typeof key).toBe('string');
            expect(sections.length).toBe(3);
            expect(version).toBe('vK1');
        });
    });

    describe('sign()', () => {
        it('should sign the given message and return the signature', () => {
            const key = keypair('password');
            const data = 'hello, world!';
            const encoder = new TextEncoder();
            const dataBytes = encoder.encode(data);
            const signature = sign(key, 'password', dataBytes);
            const sections = signature.split('.');
            expect(sections.length).toBe(2);
            expect(sections[0]).toBe('vS1');
        });
    });

    describe('verify()', () => {
        it('should return true if the signature is valid', () => {
            const key = keypair('password');
            const data = 'hello, world!';
            const encoder = new TextEncoder();
            const dataBytes = encoder.encode(data);
            const signature = sign(key, 'password', dataBytes);
            const valid = verify(key, signature, dataBytes);
            expect(valid).toBe(true);
        });

        it('should return false if the signature was corrupted', () => {
            const key = keypair('password');
            const data = 'hello, world!';
            const encoder = new TextEncoder();
            const dataBytes = encoder.encode(data);
            const signature = sign(key, 'password', dataBytes);
            const [version, base64] = signature.split('.');
            const bytes = toByteArray(base64);
            bytes[bytes.length - 1] = bytes[bytes.length - 1] === 0 ? 1 : 0;
            const corrupted = `${version}.${fromByteArray(bytes)}`;
            const valid = verify(key, corrupted, dataBytes);
            expect(valid).toBe(false);
        });
    });

    describe('getPublicKeyV1()', () => {
        it('should return the public key of the keypair', () => {
            const key = keypair('password');
            const publicKey = getPublicKeyV1(key);
            expect(publicKey).toBe(`vPK1.${key.split('.')[1]}`);
            expect(decodePublicKeyV1(publicKey).length).toBe(32);
            expect(isPublicKeyV1(publicKey)).toBe(true);
        });

        it('should return null for invalid keypairs', () => {
            expect(getPublicKeyV1(null)).toBe(null);
            expect(getPublicKeyV1('abc')).toBe(null);
            expect(getPublicKeyV1('vK1.abc')).toBe(null);
            expect(getPublicKeyV1('vK1.YWJj.YWJj')).toBe(null);
        });
    });

    describe('decodePublicKeyV1()', () => {
        it('should return null for invalid public keys', () => {
            expect(decodePublicKeyV1(null)).toBe(null);
            expect(decodePublicKeyV1('abc')).toBe(null);
            expect(decodePublicKeyV1('vPK1.YWJj')).toBe(null);
            expect(decodePublicKeyV1('vPK1.!!!')).toBe(null);
            expect(isPublicKeyV1(123)).toBe(false);
        });
    });

    describe('verifyWithPublicKeyV1()', () => {
        const encoder = new TextEncoder();
        const data = encoder.encode('hello, world!');

        it('should return true if the signature is valid', () => {
            const key = keypair('password');
            const signature = sign(key, 'password', data);
            expect(
                verifyWithPublicKeyV1(getPublicKeyV1(key), signature, data)
            ).toBe(true);
        });

        it('should return false if the data was changed', () => {
            const key = keypair('password');
            const signature = sign(key, 'password', data);
            expect(
                verifyWithPublicKeyV1(
                    getPublicKeyV1(key),
                    signature,
                    encoder.encode('hello, world?')
                )
            ).toBe(false);
        });

        it('should return false if the signature was made by another key', () => {
            const key1 = keypair('password');
            const key2 = keypair('password');
            const signature = sign(key2, 'password', data);
            expect(
                verifyWithPublicKeyV1(getPublicKeyV1(key1), signature, data)
            ).toBe(false);
        });

        it('should return false if the signature was corrupted', () => {
            const key = keypair('password');
            const signature = sign(key, 'password', data);
            const [version, base64] = signature.split('.');
            const bytes = toByteArray(base64);
            bytes[0] = bytes[0] === 0 ? 1 : 0;
            expect(
                verifyWithPublicKeyV1(
                    getPublicKeyV1(key),
                    `${version}.${fromByteArray(bytes)}`,
                    data
                )
            ).toBe(false);
        });

        it('should return false for malformed inputs', () => {
            const key = keypair('password');
            const publicKey = getPublicKeyV1(key);
            const signature = sign(key, 'password', data);
            expect(verifyWithPublicKeyV1(null, signature, data)).toBe(false);
            expect(verifyWithPublicKeyV1(key, signature, data)).toBe(false);
            expect(verifyWithPublicKeyV1(publicKey, null, data)).toBe(false);
            expect(verifyWithPublicKeyV1(publicKey, 'abc', data)).toBe(false);
            expect(verifyWithPublicKeyV1(publicKey, 'vS1.YWJj', data)).toBe(
                false
            );
            expect(verifyWithPublicKeyV1(publicKey, 'vS1.!!!', data)).toBe(
                false
            );
        });
    });

    describe('decryptPrivateKeyV1()', () => {
        const encoder = new TextEncoder();
        const data = encoder.encode('hello, world!');

        it('should return a secret key that makes the same signatures as signV1()', () => {
            const key = keypair('password');
            const secretKey = decryptPrivateKeyV1(key, 'password');
            expect(secretKey.length).toBe(64);
            const signature = signWithPrivateKeyV1(secretKey, data);
            expect(signature).toBe(sign(key, 'password', data));
            expect(
                verifyWithPublicKeyV1(getPublicKeyV1(key), signature, data)
            ).toBe(true);
        });

        it('should throw if the password is wrong', () => {
            const key = keypair('password');
            expect(() => decryptPrivateKeyV1(key, 'wrong')).toThrow();
        });

        it('should throw if the keypair is invalid', () => {
            expect(() => decryptPrivateKeyV1('abc', 'password')).toThrow();
            expect(() => decryptPrivateKeyV1(null, 'password')).toThrow();
        });
    });

    describe('signWithPrivateKeyV1()', () => {
        it('should throw if the secret key is invalid', () => {
            expect(() =>
                signWithPrivateKeyV1(new Uint8Array(3), new Uint8Array(1))
            ).toThrow();
        });
    });
});
