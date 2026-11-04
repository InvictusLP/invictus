import type { Measured, PoolAnalytics } from '@invictus/contracts';
import { divideRatios, formatRatio, parseRatio } from '@invictus/core';
import { alignDown } from '@invictus/data';
import { type Ctx, handler } from '../../http/bind.ts';
import { type Freshness, figure, missing } from '../../reads/figure.ts';
import { findPool } from '../../reads/pool-path.ts';

const DAY = 86_400;

const DAYS = `
SELECT extract(epoch FROM day)::bigint AS day, fees_usd::text AS fees_usd, volume_usd::text AS volume_usd
FROM market.pool_days
WHERE pool_id = $1 AND day >= to_timestamp($2)`;

const WINDOW = `
SELECT fee_apr::text AS fee_apr, volume_usd::text AS volume_usd, tvl_usd::text AS tvl_usd,
       extract(epoch FROM as_of)::bigint AS as_of
FROM market.pool_windows
WHERE pool_id = $1 AND timeframe = '1d'`;

type DayRow = { day: string; fees_usd: string | null; volume_usd: string | null };
type DayWindow = { fee_apr: string | null; volume_usd: string | null; tvl_usd: string | null; as_of: string };

/** Volume over liquidity to six places toward zero; unavailable without both or with no liquidity. */
function volumeToTvl(window: DayWindow | undefined, fresh: Freshness): Measured<string> {
  if (!window) return missing('no figures stored for the last day');
  if (window.volume_usd === null || window.tvl_usd === null) return missing('volume or liquidity is not stored');
  const tvl = parseRatio(window.tvl_usd);
  if (tvl.numerator === 0n) return missing('the pool holds no liquidity');
  return figure(
    formatRatio(divideRatios(parseRatio(window.volume_usd), tvl), 6, 'toward-zero'),
    window.as_of,
    '',
    fresh,
  );
}

/**
 * The last `days` UTC days of fees and volume, oldest first, one entry per day. A day the worker stored no value for
 * is `unavailable` with a reason: a gap on the chart, never zero.
 */
function poolAnalytics(
  days: readonly DayRow[],
  window: DayWindow | undefined,
  count: number,
  fresh: Freshness,
): PoolAnalytics {
  const stored = new Map(days.map((row) => [Number(row.day), row]));
  const today = alignDown(fresh.now, DAY);
  const series = (pick: 'fees_usd' | 'volume_usd') =>
    Array.from({ length: count }, (_, index) => {
      const day = today - (count - 1 - index) * DAY;
      const value = stored.get(day)?.[pick] ?? null;
      // A closed day's figure is final, so it is never stale; it was read when the day ended, today's as of now.
      return {
        day,
        value: (value === null
          ? missing('no value stored for this day')
          : { status: 'exact', value, observedAt: Math.min(day + DAY, fresh.now) }) satisfies Measured<string>,
      };
    });
  return {
    windowDays: count,
    feeAprPercent: figure(window?.fee_apr ?? null, window?.as_of ?? null, 'no fee APR stored for the last day', fresh),
    volumeToTvl: volumeToTvl(window, fresh),
    feesUsd: series('fees_usd'),
    volumeUsd: series('volume_usd'),
    asOf: fresh.now,
  };
}

const MAX_AGE_SECONDS = 10;

/** Daily fees and volume, from `market.pool_days`. */
export const getPoolAnalytics = handler(
  'getPoolAnalytics',
  async ({ services, settings, clock }: Ctx, { path }) => {
    const pool = await findPool(services.pool, path);
    const now = Math.floor(clock.now() / 1000);
    const { staleAfterSeconds, analyticsDays } = settings()['api.market'];
    const [days, window] = await Promise.all([
      services.pool.query<DayRow>(DAYS, [pool.poolId, alignDown(now, DAY) - (analyticsDays - 1) * DAY]),
      services.pool.query<DayWindow>(WINDOW, [pool.poolId]),
    ]);
    return poolAnalytics(days.rows, window.rows[0], analyticsDays, { now, staleAfter: staleAfterSeconds });
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 60,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
