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
import type { ServiceAccountNonceStore } from '@casual-simulation/aux-records';
import { traced } from '@casual-simulation/aux-records/tracing/TracingDecorators';
import type { SpanOptions } from '@opentelemetry/api';
import { SpanKind } from '@opentelemetry/api';
import {
    SEMATTRS_DB_NAME,
    SEMRESATTRS_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';
import type { RedisClientType } from 'redis';

const TRACE_NAME = 'RedisServiceAccountNonceStore';
const SPAN_OPTIONS: SpanOptions = {
    kind: SpanKind.PRODUCER,
    attributes: {
        [SEMATTRS_DB_NAME]: 'redis',
        [SEMRESATTRS_SERVICE_NAME]: 'redis',
    },
};

/**
 * Defines a ServiceAccountNonceStore that uses Redis to remember which service request IDs have been used.
 * Uses SET NX so that checking and marking a request ID is atomic, even across multiple server processes.
 */
export class RedisServiceAccountNonceStore implements ServiceAccountNonceStore {
    private _redis: RedisClientType;
    private _namespace: string;

    constructor(redis: RedisClientType, namespace: string) {
        this._redis = redis;
        this._namespace = namespace;
    }

    @traced(TRACE_NAME, SPAN_OPTIONS)
    async tryUseNonce(nonce: string, expireSeconds: number): Promise<boolean> {
        const result = await this._redis.set(
            `${this._namespace}/${nonce}`,
            '1',
            {
                NX: true,
                EX: Math.max(1, Math.ceil(expireSeconds)),
            }
        );
        return result === 'OK';
    }
}
