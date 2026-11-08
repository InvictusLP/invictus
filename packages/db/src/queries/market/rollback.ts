import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';
import type { DepthChangeRow } from './pool-depth.ts';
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

/**
 * Deletes the chain's swaps of blocks `from`..`to` that are one of `events` (block hash as hex without `0x`, log index)
 * and returns them. The block bounds keep the delete on the chain's block index.
 */
export const deleteSwapsByEvent = async (
  db: Kysely<DB>,
  chainNo: number,
  range: Readonly<{ from: bigint; to: bigint }>,
  events: readonly { blockHash: string; logIndex: number }[],
): Promise<SwapRow[]> => {
  if (events.length === 0) return [];
  const result = await sql<SwapRow>`
    DELETE FROM market.swaps s USING jsonb_to_recordset(${toRecords(events)}::jsonb) AS e("blockHash" text, "logIndex" integer)
    WHERE s.chain_no = ${chainNo} AND s.block_number BETWEEN ${range.from.toString()}::bigint AND ${range.to.toString()}::bigint
      AND encode(s.block_hash, 'hex') = e."blockHash" AND s.event_index = e."logIndex"
    RETURNING s.*`.execute(db);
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
  reserve0: string | null;
  reserve1: string | null;
  active_bin_id: number | null;
  revision: string;
};

/**
 * Sets the price, tick, active bin, liquidity, reserves and revision of existing pool states, whatever revision they hold. The fee and the
 * protocol facts are what the creation event announced, not something a swap changes, so they stay.
 */
export const rewindPoolStates = async (db: Kysely<DB>, rows: readonly PoolRewind[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    UPDATE market.pool_state p SET block_number = v.block_number, block_time = coalesce(v.block_time, p.block_time),
      sqrt_price = v.sqrt_price, tick = v.tick, liquidity = v.liquidity, reserve0 = v.reserve0,
      reserve1 = v.reserve1, active_bin_id = v.active_bin_id, revision = v.revision
    FROM jsonb_to_recordset(${toRecords(rows)}::jsonb) AS v(pool_id bigint, block_number bigint,
      block_time timestamptz, sqrt_price numeric, tick integer, liquidity numeric, reserve0 numeric, reserve1 numeric, active_bin_id integer, revision bigint)
    WHERE p.pool_id = v.pool_id`.execute(db);
};

/**
 * For pools whose orphaned events only moved liquidity: takes each change that sat in the pool's current tick range
 * out of its active liquidity, and sets the block and revision to the fork point. A pool with unknown liquidity stays
 * unknown.
 */
export const takeLiquidityBack = async (
  db: Kysely<DB>,
  changes: readonly DepthChangeRow[],
  block: bigint,
  revision: bigint,
): Promise<void> => {
  if (changes.length === 0) return;
  await sql`
    UPDATE market.pool_state s SET block_number = ${block.toString()}::bigint, revision = ${revision.toString()}::bigint,
      liquidity = s.liquidity - coalesce(d.delta, 0)
    FROM (
      SELECT p.pool_id, sum(c.liquidity_delta) FILTER (WHERE p.tick >= c.tick_lower AND p.tick < c.tick_upper) AS delta
      FROM jsonb_to_recordset(${toRecords(changes)}::jsonb) AS c(pool_id bigint, tick_lower integer, tick_upper integer,
        liquidity_delta numeric)
      JOIN market.pool_state p ON p.pool_id = c.pool_id
      GROUP BY p.pool_id
    ) d
    WHERE s.pool_id = d.pool_id`.execute(db);
};

/**
 * For pools rewound to the state of their latest remaining swap: adds the liquidity changes that came after that swap
 * and are still kept, since the swap's liquidity does not include them. Only changes in range of the swap's tick count,
 * as when the handlers moved the liquidity. Run after the changes above the fork point are deleted.
 */
export const addLiquidityAfterSwap = async (db: Kysely<DB>, poolIds: readonly string[]): Promise<void> => {
  if (poolIds.length === 0) return;
  await sql`
    UPDATE market.pool_state s SET liquidity = s.liquidity + d.delta
    FROM (
      SELECT p.pool_id, sum(c.liquidity_delta) AS delta
      FROM market.pool_state p
      JOIN market.pool_depth_changes c ON c.pool_id = p.pool_id
      WHERE p.pool_id = ANY(${poolIds}::bigint[]) AND p.tick >= c.tick_lower AND p.tick < c.tick_upper
        AND c.block_number::numeric * 4294967296 + c.event_index > p.revision
      GROUP BY p.pool_id
    ) d
    WHERE s.pool_id = d.pool_id`.execute(db);
};
