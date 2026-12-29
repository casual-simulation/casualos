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
import { DateTime } from 'luxon';
import {
    getConfiguredSubscriptionPeriod,
    getDefaultSubscriptionPeriod,
    numericPeriodBounds,
    withUsagePeriod,
} from './SubscriptionPeriod';

describe('getDefaultSubscriptionPeriod()', () => {
    const now = DateTime.fromISO('2026-03-15T12:00:00.000Z', { zone: 'utc' });

    it('uses one month when a user has no configured period', () => {
        expect(getDefaultSubscriptionPeriod(null, now)).toEqual({
            currentPeriodStartMs: now.minus({ months: 1 }).toMillis(),
            currentPeriodEndMs: now.toMillis(),
        });
        expect(getDefaultSubscriptionPeriod(undefined, now)).toEqual(
            getDefaultSubscriptionPeriod(null, now)
        );
        expect(
            getDefaultSubscriptionPeriod({ days: 0, months: 0 }, now)
        ).toEqual(getDefaultSubscriptionPeriod(null, now));
    });

    it('uses the configured period length', () => {
        expect(
            getDefaultSubscriptionPeriod({ days: 7, months: 0 }, now)
        ).toEqual({
            currentPeriodStartMs: now.minus({ days: 7, months: 0 }).toMillis(),
            currentPeriodEndMs: now.toMillis(),
        });
    });
});

describe('getConfiguredSubscriptionPeriod()', () => {
    const now = DateTime.fromISO('2026-03-15T12:00:00.000Z', { zone: 'utc' });

    it('leaves bounds null when no default period is configured', () => {
        expect(getConfiguredSubscriptionPeriod(null, now)).toEqual({
            currentPeriodStartMs: null,
            currentPeriodEndMs: null,
        });
        expect(
            getConfiguredSubscriptionPeriod({ days: 0, months: 0 }, now)
        ).toEqual({
            currentPeriodStartMs: null,
            currentPeriodEndMs: null,
        });
    });

    it('uses the configured period length', () => {
        expect(
            getConfiguredSubscriptionPeriod({ days: 7, months: 0 }, now)
        ).toEqual(getDefaultSubscriptionPeriod({ days: 7, months: 0 }, now));
    });
});

describe('withUsagePeriod()', () => {
    const now = DateTime.fromISO('2026-03-15T12:00:00.000Z', { zone: 'utc' });

    it('keeps an existing period', () => {
        expect(
            withUsagePeriod(
                {
                    currentPeriodStartMs: 10,
                    currentPeriodEndMs: 20,
                    subscriptionId: 'sub1',
                },
                null,
                now
            )
        ).toEqual({
            currentPeriodStartMs: 10,
            currentPeriodEndMs: 20,
            subscriptionId: 'sub1',
        });
    });

    it('fills missing bounds with a one month window', () => {
        expect(
            withUsagePeriod(
                {
                    currentPeriodStartMs: null,
                    currentPeriodEndMs: null,
                },
                null,
                now
            )
        ).toEqual(getDefaultSubscriptionPeriod(null, now));
    });
});

describe('numericPeriodBounds()', () => {
    it('omits bounds when either end of the period is null', () => {
        expect(numericPeriodBounds(null, null)).toBeUndefined();
        expect(numericPeriodBounds(1, null)).toBeUndefined();
        expect(numericPeriodBounds(undefined, 2)).toBeUndefined();
    });

    it('returns the bounds when both ends are numbers', () => {
        expect(numericPeriodBounds(10, 20)).toEqual({ gte: 10, lt: 20 });
    });
});
