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
import { generateKeyPairSync } from 'crypto';
import type { OpenIDServerConfiguration } from './OpenIDServerController';
import {
    OpenIDServerController,
    openIdServerSchema,
} from './OpenIDServerController';

const ISSUER = 'https://api.example.com/api/v2/oidc';

async function generateKey(alg: 'RS256' | 'ES256' | 'EdDSA') {
    const { privateKey, publicKey } = await jose.generateKeyPair(alg, {
        extractable: true,
    });
    return {
        privateKey: await jose.exportPKCS8(privateKey),
        publicKey: await jose.exportSPKI(publicKey),
    };
}

describe('openIdServerSchema', () => {
    const validKey = {
        keyId: 'key1',
        algorithm: 'RS256',
        privateKey: 'private',
    };

    it('should accept a valid config', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [validKey],
        });
        expect(result.success).toBe(true);
    });

    it('should allow http issuers for localhost', () => {
        const result = openIdServerSchema.safeParse({
            issuer: 'http://localhost:3002/api/v2/oidc',
            signingKeys: [validKey],
        });
        expect(result.success).toBe(true);
    });

    it.each([
        ['http://api.example.com/api/v2/oidc'],
        ['https://api.example.com/api/v2/oidc?abc=def'],
        ['https://api.example.com/api/v2/oidc#abc'],
        ['not a url'],
    ])('should reject the %s issuer', (issuer) => {
        const result = openIdServerSchema.safeParse({
            issuer,
            signingKeys: [validKey],
        });
        expect(result.success).toBe(false);
    });

    it('should require at least one signing key', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [],
        });
        expect(result.success).toBe(false);
    });

    it('should require keys to have a private or public key', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [{ keyId: 'key1', algorithm: 'RS256' }],
        });
        expect(result.success).toBe(false);
    });

    it('should require at least one key to have a private key', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [
                { keyId: 'key1', algorithm: 'RS256', publicKey: 'public' },
            ],
        });
        expect(result.success).toBe(false);
    });

    it('should reject duplicate key IDs', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [validKey, validKey],
        });
        expect(result.success).toBe(false);
    });

    it('should require the active key to have a private key', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [
                validKey,
                { keyId: 'key2', algorithm: 'RS256', publicKey: 'public' },
            ],
            activeSigningKeyId: 'key2',
        });
        expect(result.success).toBe(false);
    });

    it('should require the active key to exist', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [validKey],
            activeSigningKeyId: 'missing',
        });
        expect(result.success).toBe(false);
    });

    it('should reject unsupported algorithms', () => {
        const result = openIdServerSchema.safeParse({
            issuer: ISSUER,
            signingKeys: [{ ...validKey, algorithm: 'HS256' }],
        });
        expect(result.success).toBe(false);
    });
});

describe('OpenIDServerController', () => {
    let rsaKey: { privateKey: string; publicKey: string };
    let ecKey: { privateKey: string; publicKey: string };
    let edKey: { privateKey: string; publicKey: string };

    beforeAll(async () => {
        rsaKey = await generateKey('RS256');
        ecKey = await generateKey('ES256');
        edKey = await generateKey('EdDSA');
    });

    function create(config: Partial<OpenIDServerConfiguration> = {}) {
        return new OpenIDServerController({
            config: {
                issuer: ISSUER,
                signingKeys: [
                    {
                        keyId: 'rsa1',
                        algorithm: 'RS256',
                        privateKey: rsaKey.privateKey,
                    },
                ],
                ...config,
            },
        });
    }

    describe('getJwks()', () => {
        it('should publish only the public members of each key', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'rsa1',
                        algorithm: 'RS256',
                        privateKey: rsaKey.privateKey,
                    },
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                    {
                        keyId: 'ed1',
                        algorithm: 'EdDSA',
                        privateKey: edKey.privateKey,
                    },
                ],
            });

            const jwks = await controller.getJwks();

            expect(jwks.keys).toEqual([
                {
                    kty: 'RSA',
                    n: expect.any(String),
                    e: 'AQAB',
                    kid: 'rsa1',
                    alg: 'RS256',
                    use: 'sig',
                },
                {
                    kty: 'EC',
                    crv: 'P-256',
                    x: expect.any(String),
                    y: expect.any(String),
                    kid: 'ec1',
                    alg: 'ES256',
                    use: 'sig',
                },
                {
                    kty: 'OKP',
                    crv: 'Ed25519',
                    x: expect.any(String),
                    kid: 'ed1',
                    alg: 'EdDSA',
                    use: 'sig',
                },
            ]);

            for (let key of jwks.keys) {
                expect(key).not.toHaveProperty('d');
                expect(key).not.toHaveProperty('p');
                expect(key).not.toHaveProperty('q');
            }
        });

        it('should publish keys that only have a public key', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                    {
                        keyId: 'rsa-old',
                        algorithm: 'RS256',
                        publicKey: rsaKey.publicKey,
                    },
                ],
            });

            const jwks = await controller.getJwks();
            expect(jwks.keys.map((k) => k.kid)).toEqual(['ec1', 'rsa-old']);
        });

        it('should reject keys that do not match their algorithm', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'wrong',
                        algorithm: 'ES256',
                        privateKey: rsaKey.privateKey,
                    },
                ],
            });

            await expect(controller.getJwks()).rejects.toThrow(/wrong/);
        });

        it('should reject RSA keys that are too small', async () => {
            const small = generateKeyPairSync('rsa', {
                modulusLength: 1024,
                privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
                publicKeyEncoding: { type: 'spki', format: 'pem' },
            });
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'small',
                        algorithm: 'RS256',
                        privateKey: small.privateKey,
                    },
                ],
            });

            await expect(controller.init()).rejects.toThrow(
                /at least 2048 bits/
            );
        });

        it('should reject invalid PEM data', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'bad',
                        algorithm: 'RS256',
                        privateKey: 'not a key',
                    },
                ],
            });

            await expect(controller.init()).rejects.toThrow(/bad/);
        });
    });

    describe('signingAlgorithms', () => {
        it('should list the algorithms of the keys that can sign', () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                    {
                        keyId: 'rsa1',
                        algorithm: 'RS256',
                        publicKey: rsaKey.publicKey,
                    },
                ],
            });
            expect(controller.signingAlgorithms).toEqual(['ES256']);
        });
    });

    describe('signToken()', () => {
        it.each([
            ['RS256', 'rsa1'],
            ['ES256', 'ec1'],
            ['EdDSA', 'ed1'],
        ] as const)(
            'should sign tokens that can be verified with the JWKS (%s)',
            async (alg, kid) => {
                const key =
                    alg === 'RS256' ? rsaKey : alg === 'ES256' ? ecKey : edKey;
                const controller = create({
                    signingKeys: [
                        {
                            keyId: kid,
                            algorithm: alg,
                            privateKey: key.privateKey,
                        },
                    ],
                });

                const token = await controller.signToken(
                    { email: 'test@example.com' },
                    {
                        subject: 'userId',
                        audience: 'client1',
                        expiresInSeconds: 300,
                    }
                );

                const jwks = jose.createLocalJWKSet(await controller.getJwks());
                const result = await jose.jwtVerify(token, jwks, {
                    issuer: ISSUER,
                    audience: 'client1',
                });

                expect(result.protectedHeader).toEqual({
                    alg,
                    kid,
                    typ: 'JWT',
                });
                expect(result.payload).toEqual({
                    iss: ISSUER,
                    sub: 'userId',
                    aud: 'client1',
                    email: 'test@example.com',
                    iat: expect.any(Number),
                    exp: expect.any(Number),
                });
                expect(result.payload.exp - result.payload.iat).toBe(300);
            }
        );

        it('should sign with the active key', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'rsa1',
                        algorithm: 'RS256',
                        privateKey: rsaKey.privateKey,
                    },
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                ],
                activeSigningKeyId: 'ec1',
            });

            const token = await controller.signToken(
                {},
                { expiresInSeconds: 60 }
            );
            expect(jose.decodeProtectedHeader(token)).toMatchObject({
                alg: 'ES256',
                kid: 'ec1',
            });
        });

        it('should skip keys without a private key when picking the default', async () => {
            const controller = create({
                signingKeys: [
                    {
                        keyId: 'rsa-old',
                        algorithm: 'RS256',
                        publicKey: rsaKey.publicKey,
                    },
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                ],
            });

            const token = await controller.signToken(
                {},
                { expiresInSeconds: 60 }
            );
            expect(jose.decodeProtectedHeader(token).kid).toBe('ec1');
        });

        it('should use the given token type', async () => {
            const controller = create();
            const token = await controller.signToken(
                {},
                { expiresInSeconds: 60, type: 'at+jwt' }
            );
            expect(jose.decodeProtectedHeader(token).typ).toBe('at+jwt');
        });

        it.each([[0], [-1], [NaN], [Infinity]])(
            'should reject an expiresInSeconds of %s',
            async (expiresInSeconds) => {
                const controller = create();
                await expect(
                    controller.signToken({}, { expiresInSeconds })
                ).rejects.toThrow();
            }
        );
    });

    describe('verifyToken()', () => {
        it('should verify tokens that the server signed', async () => {
            const controller = create();
            const token = await controller.signToken(
                { scope: 'openid' },
                {
                    subject: 'userId',
                    audience: 'client1',
                    expiresInSeconds: 60,
                    type: 'at+jwt',
                }
            );

            const result = await controller.verifyToken(token, {
                audience: 'client1',
                type: 'at+jwt',
            });

            expect(result).toEqual({
                success: true,
                payload: expect.objectContaining({
                    iss: ISSUER,
                    sub: 'userId',
                    aud: 'client1',
                    scope: 'openid',
                }),
            });
        });

        it('should verify tokens signed by a retired key that is still published', async () => {
            const oldController = create({
                signingKeys: [
                    {
                        keyId: 'rsa-old',
                        algorithm: 'RS256',
                        privateKey: rsaKey.privateKey,
                    },
                ],
            });
            const token = await oldController.signToken(
                {},
                { expiresInSeconds: 60 }
            );

            const controller = create({
                signingKeys: [
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                    {
                        keyId: 'rsa-old',
                        algorithm: 'RS256',
                        publicKey: rsaKey.publicKey,
                    },
                ],
            });

            const result = await controller.verifyToken(token);
            expect(result.success).toBe(true);
        });

        it('should reject tokens signed by keys that are no longer published', async () => {
            const oldController = create();
            const token = await oldController.signToken(
                {},
                { expiresInSeconds: 60 }
            );

            const controller = create({
                signingKeys: [
                    {
                        keyId: 'ec1',
                        algorithm: 'ES256',
                        privateKey: ecKey.privateKey,
                    },
                ],
            });

            const result = await controller.verifyToken(token);
            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_token',
                errorMessage: 'The token is invalid.',
            });
        });

        it('should reject tokens from another issuer', async () => {
            const other = create({ issuer: 'https://other.example.com' });
            const token = await other.signToken({}, { expiresInSeconds: 60 });

            const controller = create();
            const result = await controller.verifyToken(token);
            expect(result.success).toBe(false);
        });

        it('should reject tokens for another audience', async () => {
            const controller = create();
            const token = await controller.signToken(
                {},
                { audience: 'client1', expiresInSeconds: 60 }
            );

            const result = await controller.verifyToken(token, {
                audience: 'client2',
            });
            expect(result.success).toBe(false);
        });

        it('should reject tokens with the wrong type', async () => {
            const controller = create();
            const token = await controller.signToken(
                {},
                { expiresInSeconds: 60 }
            );

            const result = await controller.verifyToken(token, {
                type: 'at+jwt',
            });
            expect(result.success).toBe(false);
        });

        it('should reject expired tokens', async () => {
            const controller = create();

            // Sign the token 10 seconds in the past so that it has already expired.
            const now = Date.now();
            const spy = jest
                .spyOn(Date, 'now')
                .mockImplementation(() => now - 10_000);
            let token: string;
            try {
                token = await controller.signToken({}, { expiresInSeconds: 1 });
            } finally {
                spy.mockRestore();
            }

            {
                const result = await controller.verifyToken(token);
                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_token',
                    errorMessage: 'The token has expired.',
                });
            }
        });

        it('should reject tokens that were tampered with', async () => {
            const controller = create();
            const token = await controller.signToken(
                { scope: 'openid' },
                { subject: 'userId', expiresInSeconds: 60 }
            );
            const [header, , signature] = token.split('.');
            const payload = jose.base64url.encode(
                JSON.stringify({
                    iss: ISSUER,
                    sub: 'adminId',
                    iat: Math.floor(Date.now() / 1000),
                    exp: Math.floor(Date.now() / 1000) + 60,
                })
            );

            const result = await controller.verifyToken(
                `${header}.${payload}.${signature}`
            );
            expect(result.success).toBe(false);
        });

        it('should reject unsigned tokens', async () => {
            const controller = create();
            const token = new jose.UnsecuredJWT({ sub: 'userId' })
                .setIssuer(ISSUER)
                .setIssuedAt()
                .setExpirationTime('1m')
                .encode();

            const result = await controller.verifyToken(token);
            expect(result.success).toBe(false);
        });

        it('should reject garbage', async () => {
            const controller = create();
            const result = await controller.verifyToken('abc');
            expect(result.success).toBe(false);
        });
    });
});
