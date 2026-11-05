import { CANDLE_INTERVAL_SECONDS } from '@invictus/contracts';
import { addRange, type Range } from '@invictus/data';
import { type Ctx, handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { candlePage, type StoredCandle, storedInterval } from '../../reads/candles.ts';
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
SELECT pc.base_token_id = p.token0_id AS base_is_token0, bt.symbol AS base, qt.symbol AS quote
FROM market.pools p
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = pc.base_token_id
JOIN asset.tokens qt ON qt.token_id = pc.quote_token_id
WHERE p.pool_id = $1`;

const STORED = new Set(['1m', '5m', '15m', '30m', '1h', '1d']);
const MAX_AGE_SECONDS = 10;

type Raw = Omit<StoredCandle, 'bucket'> & { bucket: string };

/** Candles of a pool from the stored buckets; 4h folds 1h. Seconds intervals are not served yet. */
export const listPoolCandles = handler(
  'listPoolCandles',
  async ({ services, settings, clock }: Ctx, { path, query }) => {
    const source = storedInterval(query.interval);
    if (!STORED.has(source)) throw new AppError(501, 'not_implemented', 'Second candles are not served yet');
    const pool = await findPool(services.pool, path);
    const now = Math.floor(clock.now() / 1000);
    const length = CANDLE_INTERVAL_SECONDS[query.interval];
    // The window ends with the bucket before `before`, or with the current one; the future has no buckets.
    const current = now - (now % length) + length;
    const to = query.before === undefined ? current : Math.min(current, Math.ceil(query.before / length) * length);
    const from = Math.max(0, to - query.limit * length);
    const args = [pool.poolId, source, from, to];
    const db = services.pool;
    const [orientation, rows, ranges, earliest] = await Promise.all([
      db.query<{ base_is_token0: boolean; base: string | null; quote: string | null }>(ORIENTATION, [pool.poolId]),
      db.query<Raw>(source === '1m' || source === '5m' || source === '15m' || source === '30m' ? LOW : HIGH, args),
      db.query<{ from: string; to: string }>(RANGES, args),
      db.query<{ earliest: string | null }>(EARLIEST, [pool.poolId, source]),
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
    return candlePage({
      interval: query.interval,
      unit: query.unit,
      from,
      to,
      rows: rows.rows.map((row) => ({ ...row, bucket: Number(row.bucket) })),
      ranges: ranges.rows.reduce<Range[]>(
        (all, row) => addRange(all, { from: Number(row.from), to: Number(row.to) }),
        [],
      ),
      earliest: first == null ? null : Number(first),
      baseIsToken0: side.base_is_token0,
      subject: { base: side.base, quote: side.quote },
      now,
      places: settings()['api.market'].candlePlaces,
    });
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 60,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
