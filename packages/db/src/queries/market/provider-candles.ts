import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';
import { lockPoolCandles } from './candles.ts';

/** A provider's bar as stored: prices as decimal text in the pool's orientation, at the start of its bucket. */
export type ProviderCandleRow = Readonly<{
  bucket: Date;
  open: string;
  high: string;
  low: string;
  close: string;
}>;

// Write path: the worker fills the days before a pool's own coverage from a provider's bars. In one transaction, with
// the pool's candle lock held (so a history fill or a repair of the same pool commits first or waits),
// 1. refuses a range that touches the pool's own coverage at that resolution: the provider's bars sit only before it,
// 2. replaces the provider bars of the range in candles_htf, so a second run with fewer bars leaves none of an older answer,
// 3. records the range as provider coverage, joined with the provider ranges it touches or overlaps.
// Writing the same range again stores the same rows.
export const writeProviderCandles = async (
  db: Kysely<DB>,
  write: Readonly<{
    poolId: string;
    resolution: '1h' | '1d';
    from: Date;
    to: Date;
    bars: readonly ProviderCandleRow[];
  }>,
): Promise<void> => {
  const { poolId, resolution, from, to, bars } = write;
  if (from >= to) throw new RangeError('The range of provider bars is empty');
  if (bars.some((bar) => bar.bucket < from || bar.bucket >= to)) throw new RangeError('A bar lies outside the range');
  await db.transaction().execute(async (trx) => {
    await lockPoolCandles(trx, poolId);
    const { rows: own } = await sql`
      SELECT 1 FROM market.candle_coverage
      WHERE pool_id = ${poolId} AND resolution = ${resolution} AND basis = 'swap' AND starts_at < ${to}
        AND ends_at > ${from} LIMIT 1`.execute(trx);
    if (own.length > 0) throw new RangeError('The range reaches the pool’s own coverage');
    await trx
      .deleteFrom('market.candles_htf')
      .where('pool_id', '=', poolId)
      .where('resolution', '=', resolution)
      .where('basis', '=', 'provider')
      .where('bucket', '>=', from)
      .where('bucket', '<', to)
      .execute();
    if (bars.length > 0) {
      // A provider bar has no volume, trade count or USD figure: they are stored as missing, never as 0.
      const rows = bars.map((bar) => ({
        pool_id: poolId,
        resolution,
        basis: 'provider',
        coverage: 'partial',
        volume_usd: null,
        usd_coverage: 'none',
        ...bar,
      }));
      await sql`
        INSERT INTO market.candles_htf
        SELECT * FROM jsonb_populate_recordset(NULL::market.candles_htf, ${toRecords(rows)}::jsonb)`.execute(trx);
    }
    await sql`
      WITH joined AS (
        DELETE FROM market.candle_coverage
        WHERE pool_id = ${poolId} AND resolution = ${resolution} AND basis = 'provider' AND starts_at <= ${to}
          AND ends_at >= ${from}
        RETURNING starts_at, ends_at)
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      SELECT ${poolId}, ${resolution}, least(${from}::timestamptz, min(starts_at)),
             greatest(${to}::timestamptz, max(ends_at)), 'provider', 'provider'
      FROM joined`.execute(trx);
  });
};
