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
    NotAuthorizedError,
    NotSupportedError,
    ServerError,
} from '@casual-simulation/aux-common/Errors';
import { verifyWithPublicKeyV1 } from '@casual-simulation/crypto';
import { traced } from './tracing/TracingDecorators';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import type {
    AuthController,
    CreateServiceAccountFailure,
    IssueServiceAccountSessionFailure,
} from './AuthController';

import type { ServiceRequestSignature } from './ServiceAccountUtils';
import {
    DEFAULT_SERVICE_ACCOUNT_SESSION_LIFETIME_MS,
    DEFAULT_SERVICE_REQUEST_MAX_CLOCK_SKEW_MS,
    formatServiceRequestMessage,
    isIpAddressAllowed,
    MAX_SERVICE_ACCOUNT_SESSION_LIFETIME_MS,
} from './ServiceAccountUtils';

export * from './ServiceAccountUtils';

const TRACE_NAME = 'ServiceAccountController';

/**
 * Defines a public key that is allowed to sign service account requests.
 */
export interface ServiceAccountKey {
    /**
     * The public identifier of the key. Sent with each request in the X-CasualOS-Key-Id header.
     */
    keyId: string;

    /**
     * The ID of the service that the key belongs to.
     * Service accounts are bound to the service (not the key), so keys can be rotated without re-creating accounts.
     */
    serviceId: string;

    /**
     * The public key in the "vPK1.<base64>" format. (See getPublicKeyV1() in @casual-simulation/crypto)
     */
    publicKey: string;

    /**
     * The IP addresses or CIDR ranges that the key may be used from.
     * If omitted or empty, then the key may be used from any IP address.
     */
    allowedIpAddresses?: string[] | null;
}

/**
 * The configuration for service accounts.
 */
export interface ServiceAccountsConfiguration {
    /**
     * The value that every signature must include as its audience.
     * This makes sure that a signature that was made for one deployment cannot be used on another deployment.
     * Usually the records API origin. (e.g. "https://api.example.com")
     */
    audience: string;

    /**
     * The public keys that may sign service account requests.
     */
    keys: ServiceAccountKey[];

    /**
     * The maximum amount of time that a request's timestamp may differ from the server's clock.
     * Defaults to 5 minutes.
     */
    maxClockSkewMs?: number | null;

    /**
     * The lifetime of service account sessions.
     * Defaults to 1 hour. Must not be more than 24 hours.
     */
    sessionLifetimeMs?: number | null;
}

/**
 * Defines an interface for a store that remembers which request IDs have been used.
 */
export interface ServiceAccountNonceStore {
    /**
     * Marks the given nonce as used.
     * Returns true if the nonce had not been used before (within its expiration time). Returns false otherwise.
     * Implementations must make this check-and-set atomic.
     * @param nonce The nonce.
     * @param expireSeconds The number of seconds that the nonce should be remembered for.
     */
    tryUseNonce(nonce: string, expireSeconds: number): Promise<boolean>;
}

/**
 * Defines a ServiceAccountNonceStore that keeps nonces in memory.
 * Only suitable for tests and single-process deployments.
 */
export class MemoryServiceAccountNonceStore
    implements ServiceAccountNonceStore
{
    private _nonces = new Map<string, number>();

    /**
     * The function that is used to get the current time. Can be overridden for tests.
     */
    now: () => number = () => Date.now();

    async tryUseNonce(nonce: string, expireSeconds: number): Promise<boolean> {
        const now = this.now();
        for (let [key, expireTimeMs] of this._nonces) {
            if (expireTimeMs <= now) {
                this._nonces.delete(key);
            }
        }

        if (this._nonces.has(nonce)) {
            return false;
        }
        this._nonces.set(nonce, now + expireSeconds * 1000);
        return true;
    }
}

export interface ServiceAccountControllerOptions {
    /**
     * The service account configuration.
     * If null, then service accounts are not supported.
     */
    config: ServiceAccountsConfiguration | null;

    /**
     * The auth controller.
     */
    auth: AuthController;

    /**
     * The store that should be used to prevent requests from being replayed.
     */
    nonceStore: ServiceAccountNonceStore;
}

/**
 * Defines a class that handles requests from trusted backend services that want to create and use service accounts.
 *
 * Requests are authorized with ed25519 signatures. The server only knows the public keys of the services,
 * so it is able to verify requests but it is never able to create them.
 */
export class ServiceAccountController {
    private _config: ServiceAccountsConfiguration | null;
    private _auth: AuthController;
    private _nonceStore: ServiceAccountNonceStore;
    private _keys: Map<string, ServiceAccountKey>;

    /**
     * The function that is used to get the current time. Can be overridden for tests.
     */
    now: () => number = () => Date.now();

    constructor(options: ServiceAccountControllerOptions) {
        this._config = options.config;
        this._auth = options.auth;
        this._nonceStore = options.nonceStore;
        this._keys = new Map();

        if (this._config) {
            const sessionLifetimeMs = this._config.sessionLifetimeMs;
            if (
                sessionLifetimeMs !== null &&
                sessionLifetimeMs !== undefined &&
                (!(sessionLifetimeMs > 0) ||
                    sessionLifetimeMs > MAX_SERVICE_ACCOUNT_SESSION_LIFETIME_MS)
            ) {
                throw new Error(
                    `The service account sessionLifetimeMs must be greater than 0 and less than or equal to ${MAX_SERVICE_ACCOUNT_SESSION_LIFETIME_MS}.`
                );
            }

            for (let key of this._config.keys) {
                if (this._keys.has(key.keyId)) {
                    throw new Error(
                        `The service account key ID "${key.keyId}" is used more than once.`
                    );
                }
                this._keys.set(key.keyId, key);
            }
        }

        this._auth.serviceAccountKeyIds = this._keys.keys();
    }

    /**
     * Gets whether service accounts are supported.
     */
    get enabled(): boolean {
        return !!this._config;
    }

    private get _maxClockSkewMs(): number {
        return (
            this._config?.maxClockSkewMs ??
            DEFAULT_SERVICE_REQUEST_MAX_CLOCK_SKEW_MS
        );
    }

    private get _sessionLifetimeMs(): number {
        return (
            this._config?.sessionLifetimeMs ??
            DEFAULT_SERVICE_ACCOUNT_SESSION_LIFETIME_MS
        );
    }

    /**
     * Verifies that the given request was signed by a configured service key.
     * @param procedure The name of the procedure that is being called.
     * @param requestId The single-use ID of the request.
     * @param signature The signature information for the request.
     */
    @traced(TRACE_NAME)
    async verifyRequest(
        procedure: string,
        requestId: string,
        signature: ServiceRequestSignature
    ): Promise<VerifyServiceRequestResult> {
        if (!this._config) {
            return {
                success: false,
                errorCode: 'not_supported',
                errorMessage: 'Service accounts are not supported.',
            };
        }

        const key =
            typeof signature.keyId === 'string'
                ? this._keys.get(signature.keyId)
                : undefined;
        if (!key) {
            return INVALID_SIGNATURE_RESULT;
        }

        if (
            key.allowedIpAddresses &&
            key.allowedIpAddresses.length > 0 &&
            !isIpAddressAllowed(signature.ipAddress, key.allowedIpAddresses)
        ) {
            console.log(
                `[ServiceAccountController] Request for key (${key.keyId}) was made from an IP address that is not allowed.`
            );
            return INVALID_SIGNATURE_RESULT;
        }

        const timestamp =
            typeof signature.timestamp === 'string' &&
            /^\d{1,16}$/.test(signature.timestamp)
                ? parseInt(signature.timestamp, 10)
                : NaN;
        if (
            !Number.isSafeInteger(timestamp) ||
            Math.abs(this.now() - timestamp) > this._maxClockSkewMs
        ) {
            return {
                success: false,
                errorCode: 'request_expired',
                errorMessage:
                    'The request timestamp is missing or too far from the server time.',
            };
        }

        if (
            typeof signature.signature !== 'string' ||
            typeof signature.body !== 'string'
        ) {
            return INVALID_SIGNATURE_RESULT;
        }

        const message = formatServiceRequestMessage({
            audience: this._config.audience,
            keyId: key.keyId,
            procedure,
            timestamp: signature.timestamp,
            body: signature.body,
        });

        if (
            !verifyWithPublicKeyV1(key.publicKey, signature.signature, message)
        ) {
            return INVALID_SIGNATURE_RESULT;
        }

        // Only check the request ID after the signature is verified so that unauthenticated callers cannot use up request IDs.
        const expireSeconds = Math.ceil((this._maxClockSkewMs * 2) / 1000);
        const firstUse = await this._nonceStore.tryUseNonce(
            `${key.serviceId}:${requestId}`,
            expireSeconds
        );
        if (!firstUse) {
            return {
                success: false,
                errorCode: 'request_replayed',
                errorMessage: 'The request ID has already been used.',
            };
        }

        return {
            success: true,
            keyId: key.keyId,
            serviceId: key.serviceId,
        };
    }

    /**
     * Creates a new service account for the service that signed the request.
     * @param request The request.
     */
    @traced(TRACE_NAME)
    async createServiceAccount(
        request: CreateSignedServiceAccountRequest
    ): Promise<CreateSignedServiceAccountResult> {
        try {
            const verified = await this.verifyRequest(
                'createServiceAccount',
                request.requestId,
                request.signature
            );
            if (verified.success === false) {
                return verified;
            }

            const result = await this._auth.createServiceAccount({
                serviceId: verified.serviceId,
                name: request.name,
            });

            if (result.success === false) {
                return result;
            }

            console.log(
                `[ServiceAccountController] Service (${verified.serviceId}) created service account (${result.userId}) with key (${verified.keyId}).`
            );

            return {
                success: true,
                userId: result.userId,
            };
        } catch (err) {
            const span = trace.getActiveSpan();
            span?.recordException(err);
            span?.setStatus({ code: SpanStatusCode.ERROR });

            console.error(
                '[ServiceAccountController] Error occurred while creating a service account',
                err
            );
            return {
                success: false,
                errorCode: 'server_error',
                errorMessage: 'A server error occurred.',
            };
        }
    }

    /**
     * Issues a short-lived session for a service account that belongs to the service that signed the request.
     * @param request The request.
     */
    @traced(TRACE_NAME)
    async issueServiceAccountSession(
        request: IssueSignedServiceAccountSessionRequest
    ): Promise<IssueSignedServiceAccountSessionResult> {
        try {
            const verified = await this.verifyRequest(
                'issueServiceAccountSession',
                request.requestId,
                request.signature
            );
            if (verified.success === false) {
                return verified;
            }

            const result = await this._auth.issueServiceAccountSession({
                userId: request.userId,
                serviceId: verified.serviceId,
                keyId: verified.keyId,
                lifetimeMs: this._sessionLifetimeMs,
                ipAddress: request.signature.ipAddress ?? null,
            });

            if (result.success === false) {
                return result;
            }

            console.log(
                `[ServiceAccountController] Service (${verified.serviceId}) was issued a session for service account (${result.userId}) with key (${verified.keyId}).`
            );

            return result;
        } catch (err) {
            const span = trace.getActiveSpan();
            span?.recordException(err);
            span?.setStatus({ code: SpanStatusCode.ERROR });

            console.error(
                '[ServiceAccountController] Error occurred while issuing a service account session',
                err
            );
            return {
                success: false,
                errorCode: 'server_error',
                errorMessage: 'A server error occurred.',
            };
        }
    }
}

const INVALID_SIGNATURE_RESULT: VerifyServiceRequestFailure = {
    success: false,
    errorCode: 'invalid_signature',
    errorMessage: 'The request signature is missing or invalid.',
};

export type VerifyServiceRequestResult =
    | VerifyServiceRequestSuccess
    | VerifyServiceRequestFailure;

export interface VerifyServiceRequestSuccess {
    success: true;

    /**
     * The ID of the key that signed the request.
     */
    keyId: string;

    /**
     * The ID of the service that the key belongs to.
     */
    serviceId: string;
}

export interface VerifyServiceRequestFailure {
    success: false;
    errorCode:
        | NotSupportedError
        | 'invalid_signature'
        | 'request_expired'
        | 'request_replayed';
    errorMessage: string;
}

export interface CreateSignedServiceAccountRequest {
    /**
     * The display name of the account.
     */
    name: string;

    /**
     * The single-use ID of the request.
     */
    requestId: string;

    /**
     * The signature information for the request.
     */
    signature: ServiceRequestSignature;
}

export type CreateSignedServiceAccountResult =
    | CreateSignedServiceAccountSuccess
    | CreateSignedServiceAccountFailure;

export interface CreateSignedServiceAccountSuccess {
    success: true;

    /**
     * The ID of the service account that was created.
     */
    userId: string;
}

export interface CreateSignedServiceAccountFailure {
    success: false;
    errorCode:
        | VerifyServiceRequestFailure['errorCode']
        | CreateServiceAccountFailure['errorCode']
        | ServerError;
    errorMessage: string;
}

export interface IssueSignedServiceAccountSessionRequest {
    /**
     * The ID of the service account.
     */
    userId: string;

    /**
     * The single-use ID of the request.
     */
    requestId: string;

    /**
     * The signature information for the request.
     */
    signature: ServiceRequestSignature;
}

export type IssueSignedServiceAccountSessionResult =
    | IssueSignedServiceAccountSessionSuccess
    | IssueSignedServiceAccountSessionFailure;

export interface IssueSignedServiceAccountSessionSuccess {
    success: true;
    userId: string;
    sessionKey: string;
    connectionKey: string;
    expireTimeMs: number;
}

export interface IssueSignedServiceAccountSessionFailure {
    success: false;
    errorCode:
        | VerifyServiceRequestFailure['errorCode']
        | IssueServiceAccountSessionFailure['errorCode']
        | NotAuthorizedError
        | ServerError;
    errorMessage: string;
    banReason?: IssueServiceAccountSessionFailure['banReason'];
}
