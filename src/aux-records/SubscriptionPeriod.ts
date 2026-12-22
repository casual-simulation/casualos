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
import { DateTime, type DurationLikeObject } from 'luxon';

/**
 * Period used when a user or studio has no active subscription period and the
 * subscription config does not set `defaultFeatures.defaultPeriodLength`.
 * Matches the schema default of one month.
 */
export const DEFAULT_UNSUBSCRIBED_PERIOD_LENGTH: DurationLikeObject = {
    months: 1,
    days: 0,
};

/**
 * The rolling window that usage limits use when there is no active
 * subscription period.
 *
 * A missing or zero-length configured period falls back to one month so
 * metrics queries never receive null bounds.
 *
 * This window ends at `now`. Subscription feature checks must not use it:
 * `isActiveSubscription()` treats a period as over once the clock passes
 * `currentPeriodEndMs`, so a window that ends at the moment metrics are
 * loaded would deny features on the next check.
 */
export function getDefaultSubscriptionPeriod(
    defaultPeriodLength?: DurationLikeObject | null,
    now: DateTime = DateTime.utc()
): { currentPeriodStartMs: number; currentPeriodEndMs: number } {
    const length = hasPositiveLength(defaultPeriodLength)
        ? defaultPeriodLength
        : DEFAULT_UNSUBSCRIBED_PERIOD_LENGTH;
    const periodStart = now.minus(length);

    return {
        currentPeriodStartMs: periodStart.toMillis(),
        currentPeriodEndMs: now.toMillis(),
    };
}

/**
 * Period bounds stored on subscription metrics.
 *
 * When `defaultFeatures.defaultPeriodLength` is missing, both bounds stay
 * null so feature checks keep treating the subscription status on its own.
 * AI usage queries fill those nulls with {@link getDefaultSubscriptionPeriod}.
 */
export function getConfiguredSubscriptionPeriod(
    defaultPeriodLength?: DurationLikeObject | null,
    now: DateTime = DateTime.utc()
): {
    currentPeriodStartMs: number | null;
    currentPeriodEndMs: number | null;
} {
    if (!hasPositiveLength(defaultPeriodLength)) {
        return {
            currentPeriodStartMs: null,
            currentPeriodEndMs: null,
        };
    }

    return getDefaultSubscriptionPeriod(defaultPeriodLength, now);
}

/**
 * Ensures an AI usage query has numeric period bounds.
 *
 * Existing bounds are kept. Missing bounds use the configured default
 * period length, or one month when that is unset.
 */
export function withUsagePeriod<
    T extends {
        currentPeriodStartMs: number | null;
        currentPeriodEndMs: number | null;
    }
>(
    metrics: T,
    defaultPeriodLength?: DurationLikeObject | null,
    now: DateTime = DateTime.utc()
): T & { currentPeriodStartMs: number; currentPeriodEndMs: number } {
    if (
        typeof metrics.currentPeriodStartMs === 'number' &&
        typeof metrics.currentPeriodEndMs === 'number'
    ) {
        return metrics as T & {
            currentPeriodStartMs: number;
            currentPeriodEndMs: number;
        };
    }

    return {
        ...metrics,
        ...getDefaultSubscriptionPeriod(defaultPeriodLength, now),
    };
}

/**
 * Bounds for a `createdAt` filter. Missing bounds are omitted so stores do
 * not send null to Prisma or Mongo.
 */
export function numericPeriodBounds(
    startMs: number | null | undefined,
    endMs: number | null | undefined
): { gte: number; lt: number } | undefined {
    if (typeof startMs !== 'number' || typeof endMs !== 'number') {
        return undefined;
    }

    return {
        gte: startMs,
        lt: endMs,
    };
}

function hasPositiveLength(
    length: DurationLikeObject | null | undefined
): length is DurationLikeObject {
    if (!length) {
        return false;
    }

    return (length.days ?? 0) > 0 || (length.months ?? 0) > 0;
}
