import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A pool's live cache is wrong from `block` on; a null block is a rebuild of its whole retained history. */
export type Invalidation = Readonly<{ poolId: string; block: string | null }>;

// Write path: the indexer owes Redis a repair when a rollback or an audit deletion changed what Postgres holds. The
// obligation is written in the same transaction, one statement for all pools, and a pool owes one row: the earliest
// block wins, and a rebuild (null) wins over any block.
export const recordInvalidations = async (
  db: Kysely<DB>,
  chainNo: number,
  entries: readonly Invalidation[],
): Promise<void> => {
  if (entries.length === 0) return;
  await db
    .insertInto('market.pool_invalidations')
    .values(entries.map((entry) => ({ chain_no: chainNo, pool_id: entry.poolId, block_number: entry.block })))
    .onConflict((conflict) =>
      conflict.columns(['chain_no', 'pool_id']).doUpdateSet({
        block_number: sql`CASE WHEN pool_invalidations.block_number IS NULL OR excluded.block_number IS NULL
          THEN NULL ELSE least(pool_invalidations.block_number, excluded.block_number) END`,
      }),
    )
    .execute();
};

/** Everything a chain still owes, in one query. */
export const readInvalidations = async (db: Kysely<DB>, chainNo: number): Promise<readonly Invalidation[]> =>
  (
    await db
      .selectFrom('market.pool_invalidations')
      .select(['pool_id', 'block_number'])
      .where('chain_no', '=', chainNo)
      .execute()
  ).map((row) => ({ poolId: row.pool_id, block: row.block_number }));

/**
 * Removes the obligations as they were read. One that changed since (a lower block, or a rebuild recorded meanwhile)
 * stays, so a repair never drops work it did not do.
 */
export const clearInvalidations = async (
  db: Kysely<DB>,
  chainNo: number,
  done: readonly Invalidation[],
): Promise<void> => {
  if (done.length === 0) return;
  await sql`
    DELETE FROM market.pool_invalidations p
    USING unnest(${done.map((entry) => entry.poolId)}::bigint[], ${done.map((entry) => entry.block)}::bigint[])
      AS read(pool_id, block_number)
    WHERE p.chain_no = ${chainNo} AND p.pool_id = read.pool_id AND p.block_number IS NOT DISTINCT FROM read.block_number`.execute(
    db,
  );
};
