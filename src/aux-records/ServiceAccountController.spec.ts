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
    decryptPrivateKeyV1,
    getPublicKeyV1,
    keypair,
    signWithPrivateKeyV1,
} from '@casual-simulation/crypto';
import { AuthController } from './AuthController';
import { MemoryAuthMessenger } from './MemoryAuthMessenger';
import { MemoryStore } from './MemoryStore';
import type {
    ServiceAccountsConfiguration,
    ServiceRequestSignature,
} from './ServiceAccountController';
import {
    formatServiceRequestMessage,
    getServiceRequestSignature,
    isIpAddressAllowed,
    MemoryServiceAccountNonceStore,
    parseIpAddress,
    ServiceAccountController,
} from './ServiceAccountController';
import { allowAllDefaultFeatures } from './SubscriptionConfiguration';

console.log = jest.fn();
console.error = jest.fn();

describe('ServiceAccountController', () => {
    const audience = 'https://api.example.com';

    // Generating keypairs is slow (scrypt), so only do it once.
    const keypair1 = keypair('password1');
    const keypair2 = keypair('password2');
    const secretKey1 = decryptPrivateKeyV1(keypair1, 'password1');
    const secretKey2 = decryptPrivateKeyV1(keypair2, 'password2');

    let store: MemoryStore;
    let auth: AuthController;
    let nonceStore: MemoryServiceAccountNonceStore;
    let controller: ServiceAccountController;
    let config: ServiceAccountsConfiguration;
    let now: number;

    function createController() {
        controller = new ServiceAccountController({
            config,
            auth,
            nonceStore,
        });
        controller.now = () => now;
    }

    function signRequest(
        procedure: string,
        input: any,
        options: {
            keyId?: string;
            secretKey?: Uint8Array;
            timestamp?: number;
            audience?: string;
            ipAddress?: string;
        } = {}
    ): ServiceRequestSignature {
        const keyId = options.keyId ?? 'key1';
        const body = JSON.stringify(input);
        const timestamp = String(options.timestamp ?? now);
        const message = formatServiceRequestMessage({
            audience: options.audience ?? audience,
            keyId,
            procedure,
            timestamp,
            body,
        });
        return {
            keyId,
            timestamp,
            signature: signWithPrivateKeyV1(
                options.secretKey ?? secretKey1,
                message
            ),
            body,
            ipAddress: options.ipAddress ?? '127.0.0.1',
        };
    }

    beforeEach(() => {
        now = 1_000_000_000;
        store = new MemoryStore({
            subscriptions: {
                subscriptions: [],
                webhookSecret: 'webhook',
                successUrl: 'success_url',
                cancelUrl: 'cancel_url',
                returnUrl: 'return_url',
                tiers: {},
                defaultFeatures: {
                    user: allowAllDefaultFeatures(),
                    studio: allowAllDefaultFeatures(),
                },
            },
        });
        auth = new AuthController(
            store,
            new MemoryAuthMessenger(),
            store,
            store
        );
        nonceStore = new MemoryServiceAccountNonceStore();
        nonceStore.now = () => now;
        config = {
            audience,
            keys: [
                {
                    keyId: 'key1',
                    serviceId: 'service1',
                    publicKey: getPublicKeyV1(keypair1),
                },
                {
                    keyId: 'key2',
                    serviceId: 'service2',
                    publicKey: getPublicKeyV1(keypair2),
                },
            ],
        };
        createController();
    });

    it('should tell the auth controller which keys are configured', () => {
        expect([...auth.serviceAccountKeyIds]).toEqual(['key1', 'key2']);
    });

    it('should throw if a key ID is used more than once', () => {
        config.keys.push({ ...config.keys[0] });
        expect(() => createController()).toThrow();
    });

    it('should throw if the session lifetime is more than 24 hours', () => {
        config.sessionLifetimeMs = 24 * 60 * 60 * 1000 + 1;
        expect(() => createController()).toThrow();
    });

    describe('createServiceAccount()', () => {
        it('should create a service account for the service that signed the request', async () => {
            const input = { name: 'My Importer', requestId: 'request1' };
            const result = await controller.createServiceAccount({
                ...input,
                signature: signRequest('createServiceAccount', input),
            });

            expect(result).toEqual({
                success: true,
                userId: expect.any(String),
            });

            const userId = (result as any).userId;
            const user = await store.findUser(userId);
            expect(user).toMatchObject({
                id: userId,
                name: 'My Importer',
                email: null,
                phoneNumber: null,
                isServiceAccount: true,
                serviceAccountServiceId: 'service1',
            });
            expect(user.role).toBeUndefined();
        });

        it('should return not_supported when service accounts are not configured', async () => {
            config = null;
            createController();

            const input = { name: 'My Importer', requestId: 'request1' };
            const result = await controller.createServiceAccount({
                ...input,
                signature: signRequest('createServiceAccount', input),
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_supported',
                errorMessage: expect.any(String),
            });
        });

        it('should reject requests that were signed for a different procedure', async () => {
            const input = { name: 'My Importer', requestId: 'request1' };
            const result = await controller.createServiceAccount({
                ...input,
                signature: signRequest('issueServiceAccountSession', input),
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_signature',
                errorMessage: expect.any(String),
            });
        });
    });

    describe('issueServiceAccountSession()', () => {
        let userId: string;

        beforeEach(async () => {
            const input = { name: 'My Importer', requestId: 'create' };
            const result = await controller.createServiceAccount({
                ...input,
                signature: signRequest('createServiceAccount', input),
            });
            userId = (result as any).userId;
        });

        it('should issue a session that expires after 1 hour by default', async () => {
            const input = { userId, requestId: 'request1' };
            const result = await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input),
            });

            expect(result).toEqual({
                success: true,
                userId,
                sessionKey: expect.any(String),
                connectionKey: expect.any(String),
                expireTimeMs: expect.any(Number),
            });

            const session = store.sessions.find((s) => s.userId === userId);
            expect(session.expireTimeMs - session.grantedTimeMs).toBe(
                60 * 60 * 1000
            );
            expect(session.revocable).toBe(true);
            expect(session.serviceAccountKeyId).toBe('key1');
            expect(session.ipAddress).toBe('127.0.0.1');

            const validation = await auth.validateSessionKey(
                (result as any).sessionKey
            );
            expect(validation).toMatchObject({
                success: true,
                userId,
                role: 'none',
                isServiceAccount: true,
            });
        });

        it('should use the configured session lifetime', async () => {
            config.sessionLifetimeMs = 10 * 60 * 1000;
            createController();

            const input = { userId, requestId: 'request1' };
            await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input),
            });

            const session = store.sessions.find((s) => s.userId === userId);
            expect(session.expireTimeMs - session.grantedTimeMs).toBe(
                10 * 60 * 1000
            );
        });

        it('should not issue sessions for accounts that belong to another service', async () => {
            const input = { userId, requestId: 'request1' };
            const result = await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input, {
                    keyId: 'key2',
                    secretKey: secretKey2,
                }),
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: expect.any(String),
            });
        });

        it('should allow any key of the same service to issue sessions', async () => {
            config.keys.push({
                keyId: 'key1-rotated',
                serviceId: 'service1',
                publicKey: getPublicKeyV1(keypair2),
            });
            createController();

            const input = { userId, requestId: 'request1' };
            const result = await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input, {
                    keyId: 'key1-rotated',
                    secretKey: secretKey2,
                }),
            });

            expect(result.success).toBe(true);
        });

        it('should not issue sessions for normal users', async () => {
            await store.saveUser({
                id: 'normalUser',
                email: 'test@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            const input = { userId: 'normalUser', requestId: 'request1' };
            const result = await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input),
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: expect.any(String),
            });
        });

        it('should invalidate sessions when the key is removed from the config', async () => {
            const input = { userId, requestId: 'request1' };
            const result = await controller.issueServiceAccountSession({
                ...input,
                signature: signRequest('issueServiceAccountSession', input),
            });

            config.keys = config.keys.filter((k) => k.keyId !== 'key1');
            createController();

            const validation = await auth.validateSessionKey(
                (result as any).sessionKey
            );
            expect(validation).toMatchObject({
                success: false,
                errorCode: 'invalid_key',
            });
        });
    });

    describe('verifyRequest()', () => {
        const input = { name: 'My Importer', requestId: 'request1' };

        it('should accept a valid request', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );

            expect(result).toEqual({
                success: true,
                keyId: 'key1',
                serviceId: 'service1',
            });
        });

        it('should reject unknown key IDs', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    keyId: 'missing',
                })
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests without a key ID', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                {
                    ...signRequest('createServiceAccount', input),
                    keyId: null,
                }
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests signed by another key', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    secretKey: secretKey2,
                })
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests signed for another audience', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    audience: 'https://staging.example.com',
                })
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests whose body was changed', async () => {
            const signature = signRequest('createServiceAccount', input);
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                {
                    ...signature,
                    body: JSON.stringify({ ...input, name: 'Changed' }),
                }
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests whose timestamp was changed', async () => {
            const signature = signRequest('createServiceAccount', input);
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                {
                    ...signature,
                    timestamp: String(now + 1),
                }
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests without a signature', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                {
                    ...signRequest('createServiceAccount', input),
                    signature: null,
                }
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'invalid_signature',
            });
        });

        it('should reject requests that are too old', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    timestamp: now - 5 * 60 * 1000 - 1,
                })
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'request_expired',
            });
        });

        it('should reject requests that are too far in the future', async () => {
            const result = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    timestamp: now + 5 * 60 * 1000 + 1,
                })
            );

            expect(result).toMatchObject({
                success: false,
                errorCode: 'request_expired',
            });
        });

        it('should accept requests within the configured clock skew', async () => {
            config.maxClockSkewMs = 60 * 1000;
            createController();

            const ok = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    timestamp: now - 60 * 1000,
                })
            );
            expect(ok.success).toBe(true);

            const expired = await controller.verifyRequest(
                'createServiceAccount',
                'request2',
                signRequest('createServiceAccount', input, {
                    timestamp: now - 60 * 1000 - 1,
                })
            );
            expect(expired).toMatchObject({
                success: false,
                errorCode: 'request_expired',
            });
        });

        it('should reject malformed timestamps', async () => {
            for (let timestamp of [null, '', 'abc', '1e9', '-5', '1.5']) {
                const result = await controller.verifyRequest(
                    'createServiceAccount',
                    'request1',
                    {
                        ...signRequest('createServiceAccount', input),
                        timestamp,
                    }
                );

                expect(result).toMatchObject({
                    success: false,
                    errorCode: 'request_expired',
                });
            }
        });

        it('should reject request IDs that were already used', async () => {
            const first = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(first.success).toBe(true);

            const second = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(second).toMatchObject({
                success: false,
                errorCode: 'request_replayed',
            });
        });

        it('should remember request IDs for twice the clock skew', async () => {
            await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );

            now += 10 * 60 * 1000 - 1;
            const replayed = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(replayed).toMatchObject({
                success: false,
                errorCode: 'request_replayed',
            });

            now += 1;
            const later = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(later.success).toBe(true);
        });

        it('should not use up request IDs when the signature is invalid', async () => {
            const invalid = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    secretKey: secretKey2,
                })
            );
            expect(invalid.success).toBe(false);

            const valid = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(valid.success).toBe(true);
        });

        it('should keep request IDs separate for each service', async () => {
            const first = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input)
            );
            expect(first.success).toBe(true);

            const second = await controller.verifyRequest(
                'createServiceAccount',
                'request1',
                signRequest('createServiceAccount', input, {
                    keyId: 'key2',
                    secretKey: secretKey2,
                })
            );
            expect(second.success).toBe(true);
        });

        describe('allowedIpAddresses', () => {
            beforeEach(() => {
                config.keys[0].allowedIpAddresses = ['10.0.0.0/8', '::1'];
                createController();
            });

            it('should accept requests from allowed IP addresses', async () => {
                for (let [i, ipAddress] of [
                    '10.1.2.3',
                    '::ffff:10.0.0.1',
                    '::1',
                ].entries()) {
                    const result = await controller.verifyRequest(
                        'createServiceAccount',
                        `request${i}`,
                        signRequest('createServiceAccount', input, {
                            ipAddress,
                        })
                    );
                    expect(result.success).toBe(true);
                }
            });

            it('should reject requests from other IP addresses', async () => {
                for (let ipAddress of ['11.0.0.1', '::2', null]) {
                    const result = await controller.verifyRequest(
                        'createServiceAccount',
                        'request1',
                        signRequest('createServiceAccount', input, {
                            ipAddress,
                        })
                    );
                    expect(result).toMatchObject({
                        success: false,
                        errorCode: 'invalid_signature',
                    });
                }
            });
        });
    });
});

describe('formatServiceRequestMessage()', () => {
    it('should join the label and fields with newlines', () => {
        const message = formatServiceRequestMessage({
            audience: 'https://api.example.com',
            keyId: 'key1',
            procedure: 'createServiceAccount',
            timestamp: '123',
            body: '{"a":1}',
        });

        expect(new TextDecoder().decode(message)).toBe(
            'casualos-service-request-v1\nhttps://api.example.com\nkey1\ncreateServiceAccount\n123\n{"a":1}'
        );
    });
});

describe('getServiceRequestSignature()', () => {
    it('should read the lowercase headers', () => {
        expect(
            getServiceRequestSignature(
                {
                    'x-casualos-key-id': 'key1',
                    'x-casualos-timestamp': '123',
                    'x-casualos-signature': 'vS1.abc',
                },
                'body',
                '127.0.0.1'
            )
        ).toEqual({
            keyId: 'key1',
            timestamp: '123',
            signature: 'vS1.abc',
            body: 'body',
            ipAddress: '127.0.0.1',
        });
    });

    it('should return nulls for missing values', () => {
        expect(getServiceRequestSignature({}, null, null)).toEqual({
            keyId: null,
            timestamp: null,
            signature: null,
            body: null,
            ipAddress: null,
        });
    });
});

describe('parseIpAddress()', () => {
    it.each([
        ['127.0.0.1', [127, 0, 0, 1]],
        ['::ffff:127.0.0.1', [127, 0, 0, 1]],
        ['::1', [...new Array(15).fill(0), 1]],
        ['fe80::1%eth0', [0xfe, 0x80, ...new Array(13).fill(0), 1]],
        [
            '2001:db8::ff00:42:8329',
            [
                0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0xff, 0x00, 0x00,
                0x42, 0x83, 0x29,
            ],
        ],
    ])('should parse %s', (address, expected) => {
        expect([...parseIpAddress(address)]).toEqual(expected);
    });

    it.each([
        null,
        '',
        'abc',
        '256.0.0.1',
        '1.2.3',
        '1.2.3.4.5',
        '1::2::3',
        '1:2:3:4:5:6:7:8:9',
        'g::1',
    ])('should return null for %s', (address) => {
        expect(parseIpAddress(address)).toBe(null);
    });
});

describe('isIpAddressAllowed()', () => {
    it.each([
        ['10.0.0.1', ['10.0.0.1'], true],
        ['10.0.0.2', ['10.0.0.1'], false],
        ['10.0.0.2', ['10.0.0.0/24'], true],
        ['10.0.1.2', ['10.0.0.0/24'], false],
        ['10.0.1.2', ['0.0.0.0/0'], true],
        ['2001:db8::1', ['2001:db8::/32'], true],
        ['2001:db9::1', ['2001:db8::/32'], false],
        ['10.0.0.1', ['::/0'], false],
        ['10.0.0.1', ['10.0.0.0/33'], false],
        ['10.0.0.1', ['10.0.0.0/abc'], false],
        ['10.0.0.1', ['invalid', '10.0.0.1'], true],
        [null, ['0.0.0.0/0'], false],
    ])('%s in %j should be %s', (address, allowed, expected) => {
        expect(isIpAddressAllowed(address, allowed)).toBe(expected);
    });
});
