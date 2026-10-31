import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

// Write path: the indexer moves a dataset's cursor in the same transaction as its batch. Read path: it reads the
// revision it expects before a batch. Both address one row by the primary key (chain_no, dataset, scope).

/** The checkpoint moved since the caller read it: another writer got there first, so the batch writes nothing. */
export class CasError extends Error {
  override readonly name = 'CasError';
}

export interface CheckpointKey {
  chainNo: number;
  dataset: string;
  scope?: string;
}

export const getCheckpoint = (db: Kysely<DB>, key: CheckpointKey) =>
  db
    .selectFrom('network.checkpoints')
    .select(['cursor_block', 'cursor_hash', 'revision'])
    .where('chain_no', '=', key.chainNo)
    .where('dataset', '=', key.dataset)
    .where('scope', '=', key.scope ?? '')
    .executeTakeFirst();

/** Creates the checkpoint at revision 0 when absent; an existing one is left as it is. */
export const startCheckpoint = async (db: Kysely<DB>, key: CheckpointKey): Promise<void> => {
  await db
    .insertInto('network.checkpoints')
    .values({ chain_no: key.chainNo, dataset: key.dataset, scope: key.scope ?? '' })
    .onConflict((oc) => oc.doNothing())
    .execute();
};

/** Moves the cursor when the stored revision is still `expect`; throws `CasError` otherwise. */
export const moveCheckpoint = async (
  db: Kysely<DB>,
  key: CheckpointKey,
  move: { expect: bigint; block: bigint; hash: Buffer | null },
): Promise<void> => {
  const moved = await db
    .updateTable('network.checkpoints')
    .set({
      cursor_block: move.block,
      cursor_hash: move.hash,
      revision: sql<string>`revision + 1`,
      updated_at: new Date(),
    })
    .where('chain_no', '=', key.chainNo)
    .where('dataset', '=', key.dataset)
    .where('scope', '=', key.scope ?? '')
    .where('revision', '=', move.expect.toString())
    .executeTakeFirst();
  if (moved.numUpdatedRows !== 1n) {
    throw new CasError(`checkpoint ${key.chainNo}/${key.dataset}/${key.scope ?? ''} is not at revision ${move.expect}`);
  }
};
