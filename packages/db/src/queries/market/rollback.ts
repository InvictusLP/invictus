import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';
import type { SwapRow } from './swaps.ts';

// Write path: the indexer undoes the blocks of a reorg inside the transaction that moves the checkpoint back. The
// chain's swaps above the fork point go by the index (chain_no, block_number, ...); the candles those swaps fed go by
// their primary key (pool_id, resolution, bucket); a pool's latest state is rewritten even to a lower revision, which
// is the one place the revision rule of `upsertPoolStates` does not apply.

/** Deletes the chain's swaps above `block` and returns them, so the caller knows what to refold. */
export const deleteSwapsAbove = async (db: Kysely<DB>, chainNo: number, block: bigint): Promise<SwapRow[]> => {
  const result = await sql<SwapRow>`
    DELETE FROM market.swaps WHERE chain_no = ${chainNo} AND block_number > ${block.toString()}::bigint
    RETURNING *`.execute(db);
  return result.rows;
};

export type CandleKey = { pool_id: string; resolution: string; bucket: Date };

/** Deletes the candles with these keys; the fold writes back the ones that still hold a swap. */
export const deleteCandles = async (db: Kysely<DB>, keys: readonly CandleKey[]): Promise<void> => {
  if (keys.length === 0) return;
  const records = toRecords(keys);
  for (const [table, resolutions] of [
    [sql.table('market.candles_ltf'), ['1m', '5m', '15m', '30m']],
    [sql.table('market.candles_htf'), ['1h', '1d']],
  ] as const) {
    await sql`
      DELETE FROM ${table} c USING jsonb_to_recordset(${records}::jsonb) AS k(pool_id bigint, resolution text, bucket timestamptz)
      WHERE c.pool_id = k.pool_id AND c.resolution = k.resolution AND c.bucket = k.bucket
        AND k.resolution = ANY(${resolutions as unknown as string[]})`.execute(db);
  }
};

/** The latest swap of each pool by block and log position; a pool without a swap has no row. */
export const latestSwaps = async (db: Kysely<DB>, poolIds: readonly string[]): Promise<SwapRow[]> => {
  if (poolIds.length === 0) return [];
  const result = await sql<SwapRow>`
    SELECT DISTINCT ON (pool_id) * FROM market.swaps WHERE pool_id = ANY(${poolIds}::bigint[])
    ORDER BY pool_id, block_number DESC, event_index DESC`.execute(db);
  return result.rows;
};

export type PoolRewind = {
  pool_id: string;
  block_number: string;
  /** Absent keeps the stored time. */
  block_time?: Date;
  sqrt_price: string | null;
  tick: number | null;
  liquidity: string | null;
  /** Absent or null keeps the stored fee: a swap that carries none says nothing about it. */
  fee_ppb?: string | null;
  revision: string;
};

/** Sets the price, tick, liquidity, fee and revision of existing pool states, whatever revision they hold. */
export const rewindPoolStates = async (db: Kysely<DB>, rows: readonly PoolRewind[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    UPDATE market.pool_state p SET block_number = v.block_number, block_time = coalesce(v.block_time, p.block_time),
      sqrt_price = v.sqrt_price, tick = v.tick, liquidity = v.liquidity,
      fee_ppb = coalesce(v.fee_ppb, p.fee_ppb), revision = v.revision
    FROM jsonb_to_recordset(${toRecords(rows)}::jsonb) AS v(pool_id bigint, block_number bigint,
      block_time timestamptz, sqrt_price numeric, tick integer, liquidity numeric, fee_ppb bigint, revision bigint)
    WHERE p.pool_id = v.pool_id`.execute(db);
};
