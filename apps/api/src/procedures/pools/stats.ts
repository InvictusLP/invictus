import { WINDOWS } from '@invictus/data';
import { type PoolStats, STATS_WINDOWS, type StatsWindow } from '@invictus/schemas';
import { type Ctx, handler } from '../../http/bind.ts';
import { WINDOW_TIMES } from '../../reads/discover.ts';
import { type Freshness, figure, missing } from '../../reads/figure.ts';
import { minuteWindow } from '../../reads/pool-card.ts';
import { findPool } from '../../reads/pool-path.ts';

/** The stored window each statistics window is read from, and its length in seconds. */
const STORED = { '5m': '5m', '1h': '1h', '24h': '1d' } as const satisfies Record<StatsWindow, keyof typeof WINDOWS>;

const WINDOW_ROWS = `
SELECT timeframe, price_change_pct::text AS price_change_pct, volume_usd::text AS volume_usd, swaps, buys,
       net_flow_usd::text AS net_flow_usd, volatility_pct::text AS volatility_pct,
       active_tvl_usd::text AS active_tvl_usd, traders_low, traders_high, ${WINDOW_TIMES}
FROM market.pool_windows w
WHERE pool_id = $1 AND timeframe = ANY($2::text[])`;

type WindowRow = {
  timeframe: string;
  price_change_pct: string | null;
  volume_usd: string | null;
  swaps: number | null;
  buys: number | null;
  net_flow_usd: string | null;
  volatility_pct: string | null;
  active_tvl_usd: string | null;
  traders_low: number | null;
  traders_high: number | null;
  window_as_of: string;
  window_start: string | null;
};

/**
 * The statistics of one pool from its stored windows. A window longer than the pool's life is `unavailable`, never a
 * partial figure; a window the worker has not stored is `unavailable` too.
 */
function poolStats(rows: readonly WindowRow[], createdAt: number | null, fresh: Freshness): PoolStats {
  const byFrame = new Map(rows.map((row) => [row.timeframe, row]));
  const unavailable = (reason: string) => ({
    priceChangePercent: missing(reason),
    swaps: missing(reason),
    volumeUsd: missing(reason),
    netFlowUsd: missing(reason),
  });
  const tooYoung = (frame: keyof typeof WINDOWS) => createdAt !== null && fresh.now - createdAt < WINDOWS[frame].length;

  const windows = STATS_WINDOWS.map((window) => {
    const frame = STORED[window];
    const row = byFrame.get(frame);
    if (tooYoung(frame)) return { window, ...unavailable('the pool is younger than the window') };
    if (!row) return { window, ...unavailable('no figures stored for this window') };
    const at = row.window_as_of;
    return {
      window,
      ...minuteWindow(row),
      priceChangePercent: figure(row.price_change_pct, at, 'no price change stored', fresh),
      swaps: figure(
        row.swaps !== null && row.buys !== null ? { total: row.swaps, buys: row.buys } : null,
        at,
        'no swap count stored',
        fresh,
      ),
      volumeUsd: figure(row.volume_usd, at, 'no volume stored', fresh),
      netFlowUsd: figure(row.net_flow_usd, at, 'no net flow stored', fresh),
    };
  });
  const day = tooYoung('1d') ? undefined : byFrame.get('1d');
  const reason = tooYoung('1d') ? 'the pool is younger than a day' : 'no figures stored for the last day';
  return {
    windows,
    volatilityPercent: figure(day?.volatility_pct ?? null, day?.window_as_of ?? null, reason, fresh),
    activeTvlUsd: figure(day?.active_tvl_usd ?? null, day?.window_as_of ?? null, reason, fresh),
    traders24h: figure(
      day?.traders_low != null && day.traders_high != null ? { low: day.traders_low, high: day.traders_high } : null,
      day?.window_as_of ?? null,
      day ? 'the source does not say who swapped' : reason,
      fresh,
    ),
    asOf: rows.length > 0 ? Math.min(...rows.map((row) => Number(row.window_as_of))) : fresh.now,
  };
}

const MAX_AGE_SECONDS = 10;

/** Trading by window, from `market.pool_windows`. */
export const getPoolStats = handler(
  'getPoolStats',
  async ({ services, settings, clock }: Ctx, { path }) => {
    const pool = await findPool(services.pool, path);
    const { rows } = await services.pool.query<WindowRow>(WINDOW_ROWS, [pool.poolId, Object.values(STORED)]);
    const now = Math.floor(clock.now() / 1000);
    return poolStats(rows, pool.createdAt, { now, staleAfter: settings()['api.market'].staleAfterSeconds });
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 60,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
