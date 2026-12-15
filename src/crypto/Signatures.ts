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
import { sign as signImpl } from 'tweetnacl';
import { encrypt, decrypt } from './Encryption';
import { fromByteArray, toByteArray } from 'base64-js';

/**
 * Creates a keypair that can be used for digitally signing data.
 *
 * The returned keypair contains a version number at the beginning which determines the format of the following data.
 *
 * v1 keypairs use ed25519.
 * The output string is formatting as following with periods between the components:
 * 1. The version number (vK1) - the K is for keypair
 * 2. The base64 of the public key.
 * 3. The base64 of the encrypted private key.
 *
 * @param password The password that should be used to encrypt the private key of the keypair.
 */
export function keypair(password: string): string {
    return keypairV1(password);
}

/**
 * Creates a version 1 keypair that can be used for digitally signing data.
 *
 * The returned keypair contains a version number at the beginning which determines the format of the following data.
 *
 * v1 keypairs use ed25519.
 * The output string is formatting as following with periods between the components:
 * 1. The version number (vK1) - The K is for keypair
 * 2. The base64 of the public key.
 * 3. The base64 of the encrypted private key.
 *
 * @param password The password that should be used to encrypt the private key of the keypair.
 */
export function keypairV1(password: string): string {
    const pair = signImpl.keyPair();
    const encryptedPrivateKey = encrypt(password, pair.secretKey);
    const encoder = new TextEncoder();
    const privateKeyBytes = encoder.encode(encryptedPrivateKey);
    return `vK1.${fromByteArray(pair.publicKey)}.${fromByteArray(
        privateKeyBytes
    )}`;
}

/**
 * Creates a version 1 signature from the given keypair and returns the result.
 *
 * v1 signatures use ed25519.
 * The output string is formatted as following with periods between the components:
 * 1. The version number (vS1) - THe S is for signature.
 * 2. The base64 of the signature.
 *
 * @param keypair The keypair to use.
 * @param password The password that is used to decrypt the private key.
 * @param data The data to sign.
 */
export function sign(
    keypair: string,
    password: string,
    data: Uint8Array
): string {
    if (!keypair) {
        throw new Error('Invalid keypair. Must not be null or undefined.');
    }
    if (!password) {
        throw new Error('Invalid password. Must not be null or undefined.');
    }

    if (keypair.startsWith('vK1.')) {
        return signV1(keypair, password, data);
    }
    return null;
}

/**
 * Creates a version 1 signature from the given keypair and returns the result.
 *
 * v1 signatures use ed25519.
 * The output string is formatted as following with periods between the components:
 * 1. The version number (vS1) - THe S is for signature.
 * 2. The base64 of the signature.
 *
 * @param keypair The keypair to use.
 * @param password The password that is used to decrypt the private key.
 * @param data The data to sign.
 */
export function signV1(
    keypair: string,
    password: string,
    data: Uint8Array
): string {
    if (!keypair) {
        throw new Error('Invalid keypair. Must not be null or undefined.');
    }
    if (!password) {
        throw new Error('Invalid password. Must not be null or undefined.');
    }
    if (!keypair.startsWith('vK1.')) {
        throw new Error('Invalid keypair. Must start with "vK1."');
    }

    const [publicKey, privateKey] = decodeKeyV1(keypair);
    if (!publicKey || !privateKey) {
        throw new Error('Invalid keypair. Unable to be decoded.');
    }
    const decrypted = decrypt(password, privateKey);
    if (!decrypted) {
        throw new Error('Invalid keypair. Unable to decrypt the private key.');
    }

    const signature = signImpl.detached(data, decrypted);

    return `vS1.${fromByteArray(signature)}`;
}

/**
 * Validates that the given signature was created by the given keypair for the given data.
 * @param keypair The keypair.
 * @param signature The signature to validate.
 * @param data The data that was signed.
 */
export function verify(
    keypair: string,
    signature: string,
    data: Uint8Array
): boolean {
    if (!keypair) {
        throw new Error('Invalid keypair. Must not be null or undefined.');
    }
    if (!signature) {
        throw new Error('Invalid signature. Must not be null or undefined.');
    }
    const isV1Keypair = keypair.startsWith('vK1.');
    const isV1Signature = signature.startsWith('vS1.');
    if (isV1Keypair && isV1Signature) {
        return verifyV1(keypair, signature, data);
    } else if (isV1Keypair || isV1Signature) {
        throw new Error(
            'Mismatched keypair and signature. They must have matching versions.'
        );
    }

    return false;
}

/**
 * Validates a signature that was created by signV1().
 * @param keypair The keypair that created the signature.
 * @param signature The signature.
 * @param data The data.
 */
export function verifyV1(
    keypair: string,
    signature: string,
    data: Uint8Array
): boolean {
    if (!keypair) {
        throw new Error('Invalid keypair. Must not be null or undefined.');
    }
    if (!signature) {
        throw new Error('Invalid signature. Must not be null or undefined.');
    }
    if (!keypair.startsWith('vK1')) {
        throw new Error('Invalid keypair. Must start with "vK1."');
    }
    if (!signature.startsWith('vS1')) {
        throw new Error('Invalid signature. Must start with "vS1."');
    }

    const [publicKey, privateKey] = decodeKeyV1(keypair);
    if (!publicKey || !privateKey) {
        throw new Error('Invalid keypair. Unable to be decoded.');
    }

    const signatureBytes = decodeSigV1(signature);

    return signImpl.detached.verify(data, signatureBytes, publicKey);
}

function decodeKeyV1(keypair: string): [Uint8Array, string] {
    const withoutVersion = keypair.slice('vK1.'.length);
    let nextPeriod = withoutVersion.indexOf('.');
    if (nextPeriod < 0) {
        return [null, null];
    }
    const publicKeyBase64 = withoutVersion.slice(0, nextPeriod);
    const withoutPublicKey = withoutVersion.slice(nextPeriod + 1);
    const privateKeyBase64 = withoutPublicKey;
    const publicKey = toByteArray(publicKeyBase64);
    const privateKeyBytes = toByteArray(privateKeyBase64);
    const decoder = new TextDecoder();
    const privateKey = decoder.decode(privateKeyBytes);

    return [publicKey, privateKey];
}

function decodeSigV1(signature: string): Uint8Array {
    const signatureBase64 = signature.slice('vK1.'.length);
    return toByteArray(signatureBase64);
}

/**
 * The prefix that version 1 public keys start with.
 */
const PUBLIC_KEY_V1_PREFIX = 'vPK1.';

/**
 * Gets the public key of the given version 1 keypair.
 *
 * The returned string can be shared freely. It can be used to verify signatures with {@link verifyWithPublicKeyV1},
 * but it cannot be used to create signatures.
 *
 * The output string is formatted as following with periods between the components:
 * 1. The version number (vPK1) - The PK is for public key.
 * 2. The base64 of the ed25519 public key.
 *
 * Returns null if the keypair is not a valid version 1 keypair.
 *
 * @param keypair The keypair that was created with {@link keypairV1}.
 */
export function getPublicKeyV1(keypair: string): string | null {
    if (typeof keypair !== 'string' || !keypair.startsWith('vK1.')) {
        return null;
    }
    try {
        const [publicKey] = decodeKeyV1(keypair);
        if (!publicKey || publicKey.length !== signImpl.publicKeyLength) {
            return null;
        }
        return `${PUBLIC_KEY_V1_PREFIX}${fromByteArray(publicKey)}`;
    } catch (err) {
        return null;
    }
}

/**
 * Decodes the given version 1 public key into its raw ed25519 bytes.
 * Returns null if the public key is not valid.
 * @param publicKey The public key that was returned by {@link getPublicKeyV1}.
 */
export function decodePublicKeyV1(publicKey: string): Uint8Array | null {
    if (
        typeof publicKey !== 'string' ||
        !publicKey.startsWith(PUBLIC_KEY_V1_PREFIX)
    ) {
        return null;
    }
    try {
        const bytes = toByteArray(publicKey.slice(PUBLIC_KEY_V1_PREFIX.length));
        if (bytes.length !== signImpl.publicKeyLength) {
            return null;
        }
        return bytes;
    } catch (err) {
        return null;
    }
}

/**
 * Determines whether the given string is a valid version 1 public key.
 * @param publicKey The public key.
 */
export function isPublicKeyV1(publicKey: unknown): publicKey is string {
    return decodePublicKeyV1(publicKey as string) !== null;
}

/**
 * Validates that the given version 1 signature was created by the private key that belongs to the given version 1 public key.
 *
 * Unlike {@link verifyV1}, this only needs the public key, so it can be used by parties that should not hold the (encrypted) private key.
 *
 * Returns false if the public key or signature are malformed, or if the signature is not valid for the given data.
 *
 * @param publicKey The public key that was returned by {@link getPublicKeyV1}.
 * @param signature The signature that was created by {@link signV1}.
 * @param data The data that was signed.
 */
export function verifyWithPublicKeyV1(
    publicKey: string,
    signature: string,
    data: Uint8Array
): boolean {
    const publicKeyBytes = decodePublicKeyV1(publicKey);
    if (!publicKeyBytes) {
        return false;
    }
    if (typeof signature !== 'string' || !signature.startsWith('vS1.')) {
        return false;
    }
    let signatureBytes: Uint8Array;
    try {
        signatureBytes = decodeSigV1(signature);
    } catch (err) {
        return false;
    }
    if (signatureBytes.length !== signImpl.signatureLength) {
        return false;
    }
    return signImpl.detached.verify(data, signatureBytes, publicKeyBytes);
}

/**
 * Decrypts the private key of the given version 1 keypair and returns the raw ed25519 secret key (64 bytes).
 *
 * This is useful for services that sign many messages, because decrypting the private key (via scrypt) is slow by design.
 * The returned key can be used with {@link signWithPrivateKeyV1}.
 * Keep the returned bytes in memory only.
 *
 * Throws an error if the keypair is malformed or the password is wrong.
 *
 * @param keypair The keypair that was created with {@link keypairV1}.
 * @param password The password that the private key was encrypted with.
 */
export function decryptPrivateKeyV1(
    keypair: string,
    password: string
): Uint8Array {
    if (!keypair || !keypair.startsWith('vK1.')) {
        throw new Error('Invalid keypair. Must start with "vK1."');
    }
    if (!password) {
        throw new Error('Invalid password. Must not be null or undefined.');
    }
    const [publicKey, privateKey] = decodeKeyV1(keypair);
    if (!publicKey || !privateKey) {
        throw new Error('Invalid keypair. Unable to be decoded.');
    }
    const decrypted = decrypt(password, privateKey);
    if (!decrypted || decrypted.length !== signImpl.secretKeyLength) {
        throw new Error('Invalid keypair. Unable to decrypt the private key.');
    }
    return decrypted;
}

/**
 * Creates a version 1 signature using a raw ed25519 secret key that was returned by {@link decryptPrivateKeyV1}.
 *
 * The output is the same as {@link signV1}.
 *
 * @param secretKey The 64 byte ed25519 secret key.
 * @param data The data to sign.
 */
export function signWithPrivateKeyV1(
    secretKey: Uint8Array,
    data: Uint8Array
): string {
    if (!secretKey || secretKey.length !== signImpl.secretKeyLength) {
        throw new Error('Invalid secret key. Must be 64 bytes.');
    }
    const signature = signImpl.detached(data, secretKey);
    return `vS1.${fromByteArray(signature)}`;
}
