import { CANDLE_INTERVAL_SECONDS } from '@invictus/contracts';
import { addRange, type CandleSwap, type Range } from '@invictus/data';
import { sqrtPriceToPrice } from '@invictus/protocols';
import type pg from 'pg';
import { type Ctx, handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import {
  type Bucket,
  candlePage,
  type StoredCandle,
  storedBuckets,
  storedInterval,
  swapBuckets,
} from '../../reads/candles.ts';
import { findPool } from '../../reads/pool-path.ts';

const COLUMNS = `
extract(epoch FROM bucket)::bigint AS bucket, basis, coverage, open::text, high::text, low::text, close::text,
volume0::text, volume1::text, volume_usd::text,
token0_open_usd::text, token0_high_usd::text, token0_low_usd::text, token0_close_usd::text,
token1_open_usd::text, token1_high_usd::text, token1_low_usd::text, token1_close_usd::text, usd_coverage, trades`;

const WHERE = 'WHERE pool_id = $1 AND resolution = $2 AND bucket >= to_timestamp($3) AND bucket < to_timestamp($4)';
const LOW = `SELECT ${COLUMNS} FROM market.candles_ltf ${WHERE}`;
const HIGH = `SELECT ${COLUMNS} FROM market.candles_htf ${WHERE}`;

const RANGES = `
SELECT extract(epoch FROM starts_at)::bigint AS "from", extract(epoch FROM ends_at)::bigint AS "to"
FROM market.candle_coverage
WHERE pool_id = $1 AND resolution = $2 AND ends_at > to_timestamp($3) AND starts_at < to_timestamp($4)`;

const EARLIEST = `
SELECT extract(epoch FROM min(starts_at))::bigint AS earliest FROM market.candle_coverage
WHERE pool_id = $1 AND resolution = $2`;

const ORIENTATION = `
SELECT pc.base_token_id = p.token0_id AS base_is_token0, bt.symbol AS base, qt.symbol AS quote,
       p.family, t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = pc.base_token_id
JOIN asset.tokens qt ON qt.token_id = pc.quote_token_id
WHERE p.pool_id = $1`;

// Newest first and bounded: a cut page drops its oldest second, which may be partial.
const SWAPS = `
SELECT floor(extract(epoch FROM block_time))::bigint AS time, sqrt_price::text AS sqrt_price, amount0::text AS amount0,
       amount1::text AS amount1
FROM market.swaps
WHERE pool_id = $1 AND block_time >= to_timestamp($2) AND block_time < to_timestamp($3) AND sqrt_price IS NOT NULL
ORDER BY block_time DESC, block_number DESC, tx_index DESC, event_index DESC
LIMIT $4`;

const SECONDS = new Set<string>(['1s', '5s', '15s', '30s']);
const DAY = 86_400;
const abs = (value: bigint) => (value < 0n ? -value : value);
const MAX_AGE_SECONDS = 10;

type Raw = Omit<StoredCandle, 'bucket'> & { bucket: string };

/**
 * Runs the reads of one answer in one snapshot, so a bucket's rows and the coverage that vouches for them are from the
 * same committed state (each statement of a default transaction would see its own).
 */
async function consistent<T>(
  db: Pick<pg.Pool, 'connect'>,
  reads: (read: <R extends pg.QueryResultRow>(sql: string, args: unknown[]) => Promise<R[]>) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const answer = await reads(async (sql, args) => (await client.query(sql, args)).rows);
    await client.query('COMMIT');
    return answer;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

type SwapRow = { time: string; sqrt_price: string; amount0: string; amount1: string };
type Side = { base_is_token0: boolean; base: string | null; quote: string | null; family: string };

/** The swaps of a window as candle inputs, oldest first; position in the query's order stands for the revision. */
function swapsOf(rows: readonly SwapRow[], decimals0: number, decimals1: number): CandleSwap[] {
  return [...rows].reverse().map((row, index) => ({
    revision: BigInt(index),
    time: Number(row.time),
    price: sqrtPriceToPrice(BigInt(row.sqrt_price), decimals0, decimals1),
    amount0: abs(BigInt(row.amount0)),
    amount1: abs(BigInt(row.amount1)),
    usd: null,
  }));
}

/** Candles of a pool: stored buckets, 4h folded from 1h, seconds folded from swaps (tick pools only). */
export const listPoolCandles = handler(
  'listPoolCandles',
  async ({ services, settings, clock }: Ctx, { path, query }) => {
    const seconds = SECONDS.has(query.interval);
    // Seconds are built from swaps; the minute coverage says which time the indexer saw.
    const source = seconds ? '1m' : storedInterval(query.interval);
    const pool = await findPool(services.pool, path);
    const now = Math.floor(clock.now() / 1000);
    const { candlePlaces, secondsMaxSwaps, swapDays } = settings()['api.market'];
    const length = CANDLE_INTERVAL_SECONDS[query.interval];
    // The window ends with the bucket before `before`, or with the current one; the future has no buckets.
    const current = now - (now % length) + length;
    const to = query.before === undefined ? current : Math.min(current, Math.ceil(query.before / length) * length);
    let from = Math.max(0, to - query.limit * length);
    const args = [pool.poolId, source, from, to];
    const db = services.pool;
    const stored = !seconds;
    const [orientation, earliest, { rows, ranges }] = await Promise.all([
      db.query<Side & { decimals0: number | null; decimals1: number | null }>(ORIENTATION, [pool.poolId]),
      db.query<{ earliest: string | null }>(EARLIEST, [pool.poolId, source]),
      consistent(db, async (read) => ({
        rows: stored
          ? await read<Raw>(['1m', '5m', '15m', '30m'].includes(source) ? LOW : HIGH, args)
          : await read<SwapRow>(SWAPS, [pool.poolId, from, to, secondsMaxSwaps + 1]),
        ranges: await read<{ from: string; to: string }>(RANGES, args),
      })),
    ]);
    const side = orientation.rows[0];
    // The pool exists but its card or a token symbol is not stored yet: a later read may answer.
    if (!side?.base || !side.quote)
      throw new AppError(
        503,
        'unavailable',
        'Candles are not available yet: the pool has no card or a token has no symbol',
      );
    const first = earliest.rows[0]?.earliest;
    let known = first == null ? null : Number(first);
    let dense = false;
    let buckets: Map<number, Bucket>;
    const covered = ranges.reduce<Range[]>(
      (all, row) => addRange(all, { from: Number(row.from), to: Number(row.to) }),
      [],
    );
    if (stored) {
      buckets = storedBuckets(
        query.interval,
        (rows as Raw[]).map((row) => ({ ...row, bucket: Number(row.bucket) })),
        covered,
      );
    } else {
      // Only a tick pool has swap prices; swaps past their retention are gone, so their time is not covered.
      const tick = side.family === 'tick' && side.decimals0 != null && side.decimals1 != null;
      let swaps = tick ? (rows as SwapRow[]) : [];
      if (swaps.length > secondsMaxSwaps) {
        const oldest = Number((swaps.at(-1) as SwapRow).time);
        from = Math.ceil((oldest + 1) / length) * length;
        swaps = swaps.filter((row) => Number(row.time) >= from);
        // One bucket holds more swaps than a page may read: its candle is not known, so it is `missing`, and the
        // cursor still moves past it.
        if (from >= to) {
          from = to - length;
          dense = true;
        }
      }
      const kept = Math.ceil((now - swapDays * DAY) / length) * length;
      known = tick && known !== null ? Math.max(known, kept) : null;
      buckets = swapBuckets(swapsOf(swaps, side.decimals0 ?? 0, side.decimals1 ?? 0), query.interval, covered);
    }
    return candlePage({
      interval: query.interval,
      unit: query.unit,
      from,
      to,
      buckets,
      ranges: dense ? [] : covered,
      earliest: known,
      baseIsToken0: side.base_is_token0,
      subject: { base: side.base, quote: side.quote },
      now,
      places: candlePlaces,
    });
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 60,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
