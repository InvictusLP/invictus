import { type Insertable, type Kysely, sql } from 'kysely';
import type { Candles, DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer stores the candles its fold returns, by the primary key (pool_id, resolution, bucket); 1m to
// 30m go to candles_ltf, 1h and 1d to candles_htf. A row replaces the stored one whole: the fold, not this query,
// merges with what is stored, so the result does not depend on the order the batches arrived in. The caller sends one
// row per key (a statement cannot update one row twice), and a pool's candles have one writer at a time: the chain's
// lease holder, in one transaction.

/**
 * Holds, to the end of the transaction, the right to remove and rewrite a pool's candles outside the indexer's: the
 * worker's history fill and its repair take it before they look at coverage, so one cannot commit between the other's
 * check and its delete. The key is derived from the pool id, in a namespace of its own.
 */
export const lockPoolCandles = async (trx: Kysely<DB>, poolId: string): Promise<void> => {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`market.candles:${poolId}`}, 0))`.execute(trx);
};

const LTF = new Set(['1m', '5m', '15m', '30m']);

const replace = async (
  db: Kysely<DB>,
  table: 'market.candles_ltf' | 'market.candles_htf',
  rows: readonly Insertable<Candles>[],
): Promise<void> => {
  if (rows.length === 0) return;
  const target = sql.table(table);
  await sql`
    INSERT INTO ${target}
    SELECT * FROM jsonb_populate_recordset(NULL::${target}, ${toRecords(rows)}::jsonb)
    ON CONFLICT (pool_id, resolution, bucket) DO UPDATE SET basis = excluded.basis, coverage = excluded.coverage,
      open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
      volume0 = excluded.volume0, volume1 = excluded.volume1, volume_usd = excluded.volume_usd,
      token0_open_usd = excluded.token0_open_usd, token0_high_usd = excluded.token0_high_usd,
      token0_low_usd = excluded.token0_low_usd, token0_close_usd = excluded.token0_close_usd,
      token1_open_usd = excluded.token1_open_usd, token1_high_usd = excluded.token1_high_usd,
      token1_low_usd = excluded.token1_low_usd, token1_close_usd = excluded.token1_close_usd,
      usd_coverage = excluded.usd_coverage, trades = excluded.trades`.execute(db);
};

export const upsertCandles = async (db: Kysely<DB>, rows: readonly Insertable<Candles>[]): Promise<void> => {
  await replace(
    db,
    'market.candles_ltf',
    rows.filter((r) => LTF.has(r.resolution)),
  );
  await replace(
    db,
    'market.candles_htf',
    rows.filter((r) => !LTF.has(r.resolution)),
  );
};
