import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { findPool } from '../../reads/pool-path.ts';
import {
  BadRange,
  NoReplay,
  type RangeRow,
  rangeEstimate,
  type StartRow,
  type SwapRow,
} from '../../reads/range-estimate.ts';

const MAX_AGE_SECONDS = 60;
const DAY = 86_400;

const POOL = `
SELECT p.family, p.tick_spacing, t0.decimals AS decimals0, t1.decimals AS decimals1,
       pc.base_token_id = p.token0_id AS base_is_token0, coalesce(ps.fee_ppb, p.fee_ppb)::text AS fee_ppb
FROM market.pools p
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
LEFT JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
WHERE p.pool_id = $1`;

// The state the window starts from: the pool's last swap at or before its start (index: pool_id, block_time DESC).
const START = `
SELECT tick, sqrt_price::text AS sqrt_price FROM market.swaps
WHERE pool_id = $1 AND block_time <= to_timestamp($2) ORDER BY block_time DESC, block_number DESC, tx_index DESC,
  event_index DESC LIMIT 1`;

// The window's swaps in chain order, one more than the bound so a window over it is told apart from one at it.
const SWAPS = `
SELECT extract(epoch FROM block_time)::bigint::text AS time, amount0::text, amount1::text, tick,
       sqrt_price::text AS sqrt_price, liquidity::text, fee_ppb::text AS fee_ppb
FROM market.swaps
WHERE pool_id = $1 AND block_time > to_timestamp($2) AND block_time <= to_timestamp($3)
ORDER BY block_time, block_number, tx_index, event_index LIMIT $4`;

/**
 * How a price range would have done over the past days, replayed from the pool's stored swaps (see `rangeEstimate`).
 * A request the pool's prices cannot hold answers 400; a pool that cannot be replayed at all answers 503; a window the
 * stored swaps cannot back answers with every figure `unavailable` and its reason.
 */
export const estimatePoolRange = handler(
  'estimatePoolRange',
  async ({ services, settings, clock }, { path, query }) => {
    const pool = await findPool(services.pool, path);
    const { swapDays, secondsMaxSwaps } = settings()['api.market'];
    const to = Math.floor(clock.now() / 1000);
    const from = to - query.lookbackDays * DAY;
    const db = services.pool;
    const [row, start, swaps] = await Promise.all([
      db.query<RangeRow>(POOL, [pool.poolId]),
      db.query<StartRow>(START, [pool.poolId, from]),
      db.query<SwapRow>(SWAPS, [pool.poolId, from, to, secondsMaxSwaps + 1]),
    ]);
    const stored = row.rows[0];
    if (!stored) throw new AppError(404, 'not_found', 'No such pool');
    try {
      return rangeEstimate(
        stored,
        start.rows[0] ?? null,
        swaps.rows,
        query,
        { from, to },
        {
          swapDays,
          maxSwaps: secondsMaxSwaps,
        },
      );
    } catch (error) {
      if (error instanceof BadRange) throw new AppError(400, 'invalid_input', error.message);
      if (error instanceof NoReplay) throw new AppError(503, 'unavailable', error.message);
      throw error;
    }
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 0,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
