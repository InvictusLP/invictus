import { type Insertable, type Kysely, sql } from 'kysely';
import type { Candles, DB } from '../../schema.ts';
import { lockPoolCandles, upsertCandles } from './candles.ts';

/** The resolutions a pool stores candles for. */
const RESOLUTIONS = ['1m', '5m', '15m', '30m', '1h', '1d'];

// Write path: the worker fills a pool's history below the indexer's coverage. In one transaction it
// 1. removes the candles of the range, the provider's and any earlier fold's (a write with fewer swaps must leave no
//    candle of a swap that is no longer there), and cuts the range out of the provider's coverage (own coverage that
//    reaches provider buckets replaces them, so the two are never mixed in one bucket),
// 2. stores the candles built from the pool's own swaps,
// 3. records the range as history coverage for every resolution, joined with the history ranges it touches.
// The table refuses overlap with the indexer's coverage, and row-level security keeps the worker to its own rows.
// Writing the same range again stores the same rows. The pool's candle lock is held first, so a repair of the same
// pool either finished before or sees this coverage.
export const writeHistory = async (
  db: Kysely<DB>,
  history: Readonly<{ poolId: string; from: Date; to: Date; candles: readonly Insertable<Candles>[] }>,
): Promise<void> => {
  const { poolId, from, to, candles } = history;
  await db.transaction().execute(async (trx) => {
    await lockPoolCandles(trx, poolId);
    for (const table of ['market.candles_ltf', 'market.candles_htf'] as const)
      await trx
        .deleteFrom(table)
        .where('pool_id', '=', poolId)
        .where('bucket', '>=', from)
        .where('bucket', '<', to)
        .execute();
    await sql`
      WITH cut AS (
        DELETE FROM market.candle_coverage
        WHERE pool_id = ${poolId} AND basis = 'provider' AND starts_at < ${to} AND ends_at > ${from}
        RETURNING resolution, starts_at, ends_at)
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      SELECT ${poolId}, cut.resolution, v.s, v.e, 'provider', 'provider'
      FROM cut, LATERAL (VALUES (cut.starts_at, least(cut.ends_at, ${from}::timestamptz)),
                                (greatest(cut.starts_at, ${to}::timestamptz), cut.ends_at)) AS v(s, e)
      WHERE v.s < v.e`.execute(trx);
    await upsertCandles(trx, candles);
    await sql`
      WITH joined AS (
        DELETE FROM market.candle_coverage
        WHERE pool_id = ${poolId} AND basis = 'swap' AND source = 'history' AND starts_at <= ${to} AND ends_at >= ${from}
        RETURNING resolution, starts_at, ends_at)
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      SELECT ${poolId}, r.resolution, least(${from}::timestamptz, min(j.starts_at)),
             greatest(${to}::timestamptz, max(j.ends_at)), 'swap', 'history'
      FROM unnest(${RESOLUTIONS}::text[]) AS r(resolution)
      LEFT JOIN joined j ON j.resolution = r.resolution
      GROUP BY r.resolution`.execute(trx);
  });
};
