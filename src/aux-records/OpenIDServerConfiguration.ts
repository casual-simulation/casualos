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
import z from 'zod';

/**
 * The JWS algorithms that the OpenID Connect server can sign tokens with.
 */
export const OPENID_SERVER_SIGNING_ALGORITHMS = [
    'RS256',
    'ES256',
    'EdDSA',
] as const;

export type OpenIDServerSigningAlgorithm =
    (typeof OPENID_SERVER_SIGNING_ALGORITHMS)[number];

export const openIdServerSigningKeySchema = z
    .object({
        keyId: z
            .string()
            .min(1)
            .max(100)
            .regex(
                /^[A-Za-z0-9._-]+$/,
                'keyId may only contain letters, numbers, dots, underscores, and dashes.'
            )
            .describe(
                'The ID of the key. Published as the "kid" in the JWKS document and included in the header of every token that the key signs.'
            ),
        algorithm: z
            .enum(OPENID_SERVER_SIGNING_ALGORITHMS)
            .describe(
                'The JWS algorithm that the key uses. "RS256" requires an RSA key (2048 bits or more), "ES256" requires a P-256 EC key, and "EdDSA" requires an Ed25519 key. RS256 is the most widely supported by OpenID Connect clients.'
            ),
        privateKey: z
            .string()
            .min(1)
            .optional()
            .describe(
                'The PKCS#8 PEM encoded private key (-----BEGIN PRIVATE KEY-----). Keys that have a private key can sign tokens. For example, generate an RS256 key with "openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048". Either this or publicKey must be specified.'
            ),
        publicKey: z
            .string()
            .min(1)
            .optional()
            .describe(
                'The SPKI PEM encoded public key (-----BEGIN PUBLIC KEY-----). Use this instead of privateKey for retired keys that should still be published (so that tokens they already signed can be verified) but should no longer sign new tokens. Ignored when privateKey is specified.'
            ),
    })
    .refine((key) => !!key.privateKey || !!key.publicKey, {
        message: 'Either privateKey or publicKey must be specified.',
        path: ['privateKey'],
    });

export type OpenIDServerSigningKeyConfiguration = z.infer<
    typeof openIdServerSigningKeySchema
>;

export const openIdServerSchema = z
    .object({
        issuer: z
            .url()
            .refine(
                (value) => {
                    let url: URL;
                    try {
                        url = new URL(value);
                    } catch {
                        return false;
                    }
                    return (
                        (url.protocol === 'https:' ||
                            url.hostname === 'localhost' ||
                            url.hostname === '127.0.0.1') &&
                        !url.search &&
                        !url.hash
                    );
                },
                {
                    message:
                        'issuer must be an https URL (http is only allowed for localhost) without a query or fragment.',
                }
            )
            .describe(
                'The issuer identifier of the OpenID Connect server. This is included as the "iss" claim in every token that the server issues. Clients find the server metadata at "<issuer>/.well-known/openid-configuration", so this should be the records API origin followed by "/api/v2/oidc" (e.g. "https://api.example.com/api/v2/oidc").'
            ),
        signingKeys: z
            .array(openIdServerSigningKeySchema)
            .min(1)
            .describe(
                'The keys that the server uses to sign tokens. Every key is published in the JWKS document. To rotate keys, add the new key, make it the active key, and then (once every token signed by the old key has expired) remove the old key.'
            ),
        activeSigningKeyId: z
            .string()
            .min(1)
            .optional()
            .describe(
                'The keyId of the key that should sign new tokens. It must refer to a key that has a privateKey. If omitted, then the first key that has a privateKey is used.'
            ),
    })
    .superRefine((config, ctx) => {
        const keyIds = new Set<string>();
        for (let i = 0; i < config.signingKeys.length; i++) {
            const key = config.signingKeys[i];
            if (keyIds.has(key.keyId)) {
                ctx.addIssue({
                    code: 'custom',
                    message: `Duplicate signing key ID: ${key.keyId}`,
                    path: ['signingKeys', i, 'keyId'],
                });
            }
            keyIds.add(key.keyId);
        }

        if (hasValue(config.activeSigningKeyId)) {
            const active = config.signingKeys.find(
                (k) => k.keyId === config.activeSigningKeyId
            );
            if (!active || !active.privateKey) {
                ctx.addIssue({
                    code: 'custom',
                    message:
                        'activeSigningKeyId must refer to a signing key that has a privateKey.',
                    path: ['activeSigningKeyId'],
                });
            }
        } else if (!config.signingKeys.some((k) => !!k.privateKey)) {
            ctx.addIssue({
                code: 'custom',
                message: 'At least one signing key must have a privateKey.',
                path: ['signingKeys'],
            });
        }
    });

export type OpenIDServerConfiguration = z.infer<typeof openIdServerSchema>;

function hasValue<T>(value: T | null | undefined): value is T {
    return value !== null && value !== undefined;
}
