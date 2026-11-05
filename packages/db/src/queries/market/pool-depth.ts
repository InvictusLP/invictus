import { type Insertable, type Kysely, type Selectable, sql } from 'kysely';
import type { DB, PoolDepth, PoolDepthChanges } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer records each Mint and Burn as a change keyed by its place in the chain (pool, block, log
// index), so a replay inserts nothing; only the inserted changes come back, and only they move the distribution. The
// changes of the blocks a reorg can still reach are kept: undoing a block deletes its changes and applies them in
// reverse. The log is what makes a write idempotent, so the upsert and the rewind both replace the stored row.
export type DepthChangeRow = Selectable<PoolDepthChanges>;
export type PoolDepthRow = Selectable<PoolDepth>;

export const insertDepthChanges = async (
  db: Kysely<DB>,
  rows: readonly Insertable<PoolDepthChanges>[],
): Promise<DepthChangeRow[]> => {
  if (rows.length === 0) return [];
  const result = await sql<DepthChangeRow>`
    INSERT INTO market.pool_depth_changes
    SELECT * FROM jsonb_populate_recordset(NULL::market.pool_depth_changes, ${toRecords(rows)}::jsonb)
    ON CONFLICT DO NOTHING
    RETURNING *`.execute(db);
  return result.rows;
};

/** The stored distribution of each pool that has one. */
export const readPoolDepths = async (db: Kysely<DB>, poolIds: readonly string[]): Promise<PoolDepthRow[]> => {
  if (poolIds.length === 0) return [];
  const result = await sql<PoolDepthRow>`
    SELECT * FROM market.pool_depth WHERE pool_id = ANY(${poolIds}::bigint[])`.execute(db);
  return result.rows;
};

/** Stores the distributions the new changes produced, one per pool: a statement cannot update one row twice. */
export const upsertPoolDepths = async (db: Kysely<DB>, rows: readonly Insertable<PoolDepth>[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO market.pool_depth (pool_id, grid, active_id, block_number, points, state, reason, revision)
    SELECT pool_id, grid, active_id, block_number, points, coalesce(state, 'exact'), reason, coalesce(revision, 0)
    FROM jsonb_populate_recordset(NULL::market.pool_depth, ${toRecords(rows)}::jsonb)
    ON CONFLICT (pool_id) DO UPDATE SET grid = excluded.grid, active_id = excluded.active_id,
      block_number = excluded.block_number, points = excluded.points, state = excluded.state,
      reason = excluded.reason, revision = excluded.revision`.execute(db);
};

/** Deletes the chain's changes above `block` and returns them, in no order: undoing them is order-independent. */
export const deleteDepthChangesAbove = async (
  db: Kysely<DB>,
  chainNo: number,
  block: bigint,
): Promise<DepthChangeRow[]> => {
  const result = await sql<DepthChangeRow>`
    DELETE FROM market.pool_depth_changes WHERE chain_no = ${chainNo} AND block_number > ${block.toString()}::bigint
    RETURNING *`.execute(db);
  return result.rows;
};

/** Forgets the chain's changes below `block`: no reorg reaches them any more. */
export const pruneDepthChanges = async (db: Kysely<DB>, chainNo: number, block: bigint): Promise<void> => {
  await sql`
    DELETE FROM market.pool_depth_changes WHERE chain_no = ${chainNo} AND block_number < ${block.toString()}::bigint`.execute(
    db,
  );
};

export type PoolDepthRewind = Pick<
  Insertable<PoolDepth>,
  'pool_id' | 'active_id' | 'block_number' | 'points' | 'reason'
> &
  Required<Pick<Insertable<PoolDepth>, 'state' | 'revision'>>;

/** Sets the distribution of existing rows, after a reorg undid changes. */
export const rewindPoolDepths = async (db: Kysely<DB>, rows: readonly PoolDepthRewind[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    UPDATE market.pool_depth d SET active_id = v.active_id, block_number = v.block_number, points = v.points, state = v.state,
      reason = v.reason, revision = v.revision
    FROM jsonb_to_recordset(${toRecords(rows)}::jsonb) AS v(pool_id bigint, active_id integer, block_number bigint, points jsonb,
      state text, reason text, revision bigint)
    WHERE d.pool_id = v.pool_id`.execute(db);
};
