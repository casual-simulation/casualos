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
import * as jose from 'jose';
import type { JWK, JWTPayload, KeyLike } from 'jose';
import type { OpenIDServerConfiguration } from './OpenIDServerConfiguration';
import type { OpenIDServerSigningAlgorithm } from './OpenIDServerConfiguration';
import { traced } from './tracing/TracingDecorators';

export * from './OpenIDServerConfiguration';

const TRACE_NAME = 'OpenIDServerController';

/**
 * The minimum size (in bits) of RSA keys that the server accepts.
 */
const MIN_RSA_MODULUS_BITS = 2048;

/**
 * The members of a JWK that are safe to publish, for each key type.
 */
const PUBLIC_JWK_MEMBERS: { [kty: string]: string[] } = {
    RSA: ['kty', 'n', 'e'],
    EC: ['kty', 'crv', 'x', 'y'],
    OKP: ['kty', 'crv', 'x'],
};

/**
 * A public key as it is published in the JWKS document.
 */
export interface OpenIDServerPublicJWK extends JWK {
    kid: string;
    alg: OpenIDServerSigningAlgorithm;
    use: 'sig';
}

/**
 * The JSON Web Key Set that the server publishes.
 */
export interface OpenIDServerJWKS {
    keys: OpenIDServerPublicJWK[];
}

export interface OpenIDServerControllerOptions {
    /**
     * The configuration for the server.
     * Should already be validated with openIdServerSchema.
     */
    config: OpenIDServerConfiguration;
}

export interface SignOpenIDTokenOptions {
    /**
     * The subject of the token. (the "sub" claim)
     */
    subject?: string;

    /**
     * The audience of the token. (the "aud" claim)
     */
    audience?: string | string[];

    /**
     * The number of seconds after it is issued that the token expires.
     */
    expiresInSeconds: number;

    /**
     * The value of the "typ" header.
     * Defaults to "JWT". Access tokens should use "at+jwt". (RFC 9068)
     */
    type?: string;
}

export interface VerifyOpenIDTokenOptions {
    /**
     * The audience that the token must have.
     * If omitted, then the audience is not checked.
     */
    audience?: string | string[];

    /**
     * The value that the "typ" header must have.
     * If omitted, then the type is not checked.
     */
    type?: string;
}

export type VerifyOpenIDTokenResult =
    | VerifyOpenIDTokenSuccess
    | VerifyOpenIDTokenFailure;

export interface VerifyOpenIDTokenSuccess {
    success: true;

    /**
     * The verified claims of the token.
     */
    payload: JWTPayload;
}

export interface VerifyOpenIDTokenFailure {
    success: false;
    errorCode: 'invalid_token';
    errorMessage: string;
}

interface LoadedSigningKey {
    keyId: string;
    algorithm: OpenIDServerSigningAlgorithm;
    privateKey: KeyLike | null;
    publicJwk: OpenIDServerPublicJWK;
}

interface LoadedKeys {
    activeKey: LoadedSigningKey;
    keys: LoadedSigningKey[];
    jwks: OpenIDServerJWKS;
    keySet: ReturnType<typeof jose.createLocalJWKSet>;
}

/**
 * Defines a class that implements the core of an OpenID Connect server (identity provider).
 *
 * It manages the keys that the server signs tokens with, publishes their public halves as a JSON Web Key Set,
 * and signs and verifies tokens that were issued by this server.
 */
export class OpenIDServerController {
    private _config: OpenIDServerConfiguration;
    private _keys: Promise<LoadedKeys> | null = null;

    /**
     * The issuer identifier of the server.
     */
    get issuer(): string {
        return this._config.issuer;
    }

    /**
     * The algorithms that the server can sign tokens with.
     */
    get signingAlgorithms(): OpenIDServerSigningAlgorithm[] {
        const algorithms = new Set<OpenIDServerSigningAlgorithm>();
        for (let key of this._config.signingKeys) {
            if (key.privateKey) {
                algorithms.add(key.algorithm);
            }
        }
        return [...algorithms];
    }

    constructor(options: OpenIDServerControllerOptions) {
        this._config = options.config;
    }

    /**
     * Loads and validates the configured signing keys.
     * Called automatically when the keys are first needed, but can be called during startup so that invalid keys are reported right away.
     */
    @traced(TRACE_NAME)
    async init(): Promise<void> {
        await this._loadKeys();
    }

    /**
     * Gets the JSON Web Key Set (the public halves of every signing key) that clients use to verify tokens that this server issued.
     */
    @traced(TRACE_NAME)
    async getJwks(): Promise<OpenIDServerJWKS> {
        const keys = await this._loadKeys();
        return keys.jwks;
    }

    /**
     * Signs a JWT with the active signing key.
     * The "iss", "iat", and "exp" claims are set automatically.
     * @param payload The claims that should be included in the token.
     * @param options The options.
     */
    @traced(TRACE_NAME)
    async signToken(
        payload: JWTPayload,
        options: SignOpenIDTokenOptions
    ): Promise<string> {
        if (
            !Number.isFinite(options.expiresInSeconds) ||
            options.expiresInSeconds <= 0
        ) {
            throw new Error(
                '[OpenIDServerController] [signToken] expiresInSeconds must be a positive number.'
            );
        }
        const { activeKey } = await this._loadKeys();
        const nowSeconds = Math.floor(Date.now() / 1000);

        let jwt = new jose.SignJWT(payload)
            .setProtectedHeader({
                alg: activeKey.algorithm,
                kid: activeKey.keyId,
                typ: options.type ?? 'JWT',
            })
            .setIssuer(this.issuer)
            .setIssuedAt(nowSeconds)
            .setExpirationTime(
                nowSeconds + Math.floor(options.expiresInSeconds)
            );

        if (options.subject) {
            jwt = jwt.setSubject(options.subject);
        }
        if (options.audience) {
            jwt = jwt.setAudience(options.audience);
        }

        return await jwt.sign(activeKey.privateKey);
    }

    /**
     * Verifies that the given JWT was issued by this server and has not expired.
     * @param token The token that should be verified.
     * @param options The options.
     */
    @traced(TRACE_NAME)
    async verifyToken(
        token: string,
        options: VerifyOpenIDTokenOptions = {}
    ): Promise<VerifyOpenIDTokenResult> {
        const { keySet } = await this._loadKeys();
        try {
            const result = await jose.jwtVerify(token, keySet, {
                issuer: this.issuer,
                audience: options.audience,
                typ: options.type,
                algorithms: [
                    ...new Set(
                        this._config.signingKeys.map((k) => k.algorithm)
                    ),
                ],
            });
            return {
                success: true,
                payload: result.payload,
            };
        } catch (err) {
            return {
                success: false,
                errorCode: 'invalid_token',
                errorMessage:
                    err instanceof jose.errors.JWTExpired
                        ? 'The token has expired.'
                        : 'The token is invalid.',
            };
        }
    }

    private _loadKeys(): Promise<LoadedKeys> {
        if (!this._keys) {
            this._keys = this._importKeys();
            // Allow loading to be retried if it fails
            this._keys.catch(() => {
                this._keys = null;
            });
        }
        return this._keys;
    }

    private async _importKeys(): Promise<LoadedKeys> {
        const keys: LoadedSigningKey[] = [];
        for (let config of this._config.signingKeys) {
            keys.push(await importSigningKey(config));
        }

        const activeKey = this._config.activeSigningKeyId
            ? keys.find((k) => k.keyId === this._config.activeSigningKeyId)
            : keys.find((k) => !!k.privateKey);

        if (!activeKey || !activeKey.privateKey) {
            throw new Error(
                '[OpenIDServerController] [_importKeys] No signing key with a private key is available to sign tokens.'
            );
        }

        const jwks: OpenIDServerJWKS = {
            keys: keys.map((k) => k.publicJwk),
        };

        return {
            activeKey,
            keys,
            jwks,
            keySet: jose.createLocalJWKSet(jwks),
        };
    }
}

async function importSigningKey(config: {
    keyId: string;
    algorithm: OpenIDServerSigningAlgorithm;
    privateKey?: string;
    publicKey?: string;
}): Promise<LoadedSigningKey> {
    let privateKey: KeyLike | null = null;
    let jwk: JWK;
    try {
        if (config.privateKey) {
            privateKey = await jose.importPKCS8(
                config.privateKey,
                config.algorithm,
                { extractable: true }
            );
            jwk = await jose.exportJWK(privateKey);
        } else {
            const publicKey = await jose.importSPKI(
                config.publicKey,
                config.algorithm,
                { extractable: true }
            );
            jwk = await jose.exportJWK(publicKey);
        }
    } catch (err) {
        throw new Error(
            `[OpenIDServerController] [importSigningKey] Unable to import signing key "${
                config.keyId
            }" for algorithm ${config.algorithm}: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
    }

    validateKeyMatchesAlgorithm(config.keyId, config.algorithm, jwk);

    const publicMembers = PUBLIC_JWK_MEMBERS[jwk.kty];
    const publicJwkData: JWK = {};
    for (let member of publicMembers) {
        if (member in jwk) {
            (publicJwkData as any)[member] = (jwk as any)[member];
        }
    }

    const publicJwk: OpenIDServerPublicJWK = {
        ...publicJwkData,
        kid: config.keyId,
        alg: config.algorithm,
        use: 'sig',
    };

    return {
        keyId: config.keyId,
        algorithm: config.algorithm,
        privateKey,
        publicJwk,
    };
}

function validateKeyMatchesAlgorithm(
    keyId: string,
    algorithm: OpenIDServerSigningAlgorithm,
    jwk: JWK
) {
    const fail = (message: string) => {
        throw new Error(
            `[OpenIDServerController] [validateKeyMatchesAlgorithm] Signing key "${keyId}" ${message}`
        );
    };

    if (algorithm === 'RS256') {
        if (jwk.kty !== 'RSA') {
            fail('must be an RSA key to be used with RS256.');
        }
        const modulusBits = base64UrlByteLength(jwk.n) * 8;
        if (modulusBits < MIN_RSA_MODULUS_BITS) {
            fail(
                `must be at least ${MIN_RSA_MODULUS_BITS} bits. (it is ${modulusBits} bits)`
            );
        }
    } else if (algorithm === 'ES256') {
        if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
            fail('must be a P-256 EC key to be used with ES256.');
        }
    } else if (algorithm === 'EdDSA') {
        if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') {
            fail('must be an Ed25519 key to be used with EdDSA.');
        }
    }

    if (!PUBLIC_JWK_MEMBERS[jwk.kty]) {
        fail(`has an unsupported key type: ${jwk.kty}`);
    }
}

function base64UrlByteLength(value: string | undefined): number {
    if (!value) {
        return 0;
    }
    const decoded = jose.base64url.decode(value);
    // Ignore leading zero bytes
    let start = 0;
    while (start < decoded.length - 1 && decoded[start] === 0) {
        start++;
    }
    return decoded.length - start;
}
