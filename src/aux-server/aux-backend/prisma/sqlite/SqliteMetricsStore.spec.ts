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
import type { ConfigurationStore } from '@casual-simulation/aux-records';
import type { PrismaClient } from '../generated-sqlite';
import { SqliteMetricsStore } from './SqliteMetricsStore';

describe('SqliteMetricsStore', () => {
    const userId = '10e03f0c-0000-4000-8000-000000000001';

    function user(
        overrides: {
            subscriptionStatus?: string | null;
            subscriptionId?: string | null;
            subscriptionPeriodStart?: { toNumber: () => number } | null;
            subscriptionPeriodEnd?: { toNumber: () => number } | null;
        } = {}
    ) {
        return {
            id: userId,
            subscriptionId: overrides.subscriptionId ?? null,
            subscriptionStatus: overrides.subscriptionStatus ?? null,
            subscriptionPeriodStart: overrides.subscriptionPeriodStart ?? null,
            subscriptionPeriodEnd: overrides.subscriptionPeriodEnd ?? null,
            stripeAccountId: null as string | null,
            stripeAccountStatus: null as string | null,
            _count: { records: 0 },
        };
    }

    function store(options: {
        user: ReturnType<typeof user>;
        config?: unknown;
    }) {
        const aggregate = jest.fn().mockResolvedValue({
            _sum: { tokens: 0 },
        });
        const client = {
            user: {
                findUnique: jest.fn().mockResolvedValue(options.user),
            },
            aiChatMetrics: {
                aggregate,
            },
        };
        const config = {
            getSubscriptionConfiguration: jest
                .fn()
                .mockResolvedValue(options.config ?? null),
        };

        return {
            aggregate,
            metrics: new SqliteMetricsStore(
                client as unknown as PrismaClient,
                config as unknown as ConfigurationStore
            ),
        };
    }

    it('uses a one month window for a user with no subscription period', async () => {
        const { aggregate, metrics } = store({ user: user() });

        const result = await metrics.getSubscriptionAiChatMetrics({
            ownerId: userId,
        });

        const where = aggregate.mock.calls[0][0].where;
        expect(where.userId).toBe(userId);
        expect(where.createdAt.gte).toEqual(expect.any(Number));
        expect(where.createdAt.lt).toEqual(expect.any(Number));
        expect(where.createdAt.gte).not.toBeNull();
        expect(where.createdAt.lt).not.toBeNull();
        const span = where.createdAt.lt - where.createdAt.gte;
        expect(span).toBeGreaterThan(27 * 24 * 60 * 60 * 1000);
        expect(span).toBeLessThan(32 * 24 * 60 * 60 * 1000);
        expect(result.totalTokensInCurrentPeriod).toBe(0);
        expect(result.currentPeriodStartMs).toBe(where.createdAt.gte);
        expect(result.currentPeriodEndMs).toBe(where.createdAt.lt);
    });

    it('uses a one month window when subscription config has no default period', async () => {
        const { aggregate, metrics } = store({
            user: user(),
            config: { defaultFeatures: {} },
        });

        await metrics.getSubscriptionAiChatMetrics({ ownerId: userId });

        const where = aggregate.mock.calls[0][0].where;
        expect(typeof where.createdAt.gte).toBe('number');
        expect(typeof where.createdAt.lt).toBe('number');
    });

    it('leaves record metrics unbounded when no default period is configured', async () => {
        const { metrics } = store({ user: user() });

        const result = await metrics.getSubscriptionRecordMetrics({
            ownerId: userId,
        });

        expect(result.currentPeriodStartMs).toBeNull();
        expect(result.currentPeriodEndMs).toBeNull();
    });

    it('uses the stored period for an active subscription', async () => {
        const { aggregate, metrics } = store({
            user: user({
                subscriptionStatus: 'active',
                subscriptionId: 'sub_1',
                subscriptionPeriodStart: { toNumber: () => 1_000 },
                subscriptionPeriodEnd: { toNumber: () => 5_000 },
            }),
        });

        const result = await metrics.getSubscriptionAiChatMetrics({
            ownerId: userId,
        });

        expect(aggregate.mock.calls[0][0].where.createdAt).toEqual({
            gte: 1_000,
            lt: 5_000,
        });
        expect(result.currentPeriodStartMs).toBe(1_000);
        expect(result.currentPeriodEndMs).toBe(5_000);
    });
});
