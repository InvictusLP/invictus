import { type CheckpointKey, type DB, getCheckpoint, moveCheckpoint, startCheckpoint } from '@invictus/db';
import type { Kysely } from 'kysely';

/** The dataset of the checkpoint that remembers where a chain's audit is owed, so a restart does not forget it. */
const DATASET = 'audit_held';
const NONE = -1n;

export type Owed = Readonly<{
  /** What was stored when it was opened: the first block of the oldest range the audit still owed. */
  block: number | null;
  /** Stores the new oldest block, or `null` when nothing is owed; writes only when it differs from what is stored. */
  save(block: number | null): Promise<void>;
}>;

/**
 * Opens the chain's audit-owed marker. The marker is a checkpoint of its own, moved by compare-and-swap like the others,
 * so a writer that lost the lease cannot move it. Reading it is one query, saving an unchanged value none.
 */
export async function openOwed(db: Kysely<DB>, chainNo: number): Promise<Owed> {
  const key: CheckpointKey = { chainNo, dataset: DATASET };
  await startCheckpoint(db, key);
  const stored = await getCheckpoint(db, key);
  if (stored === undefined) throw new Error(`checkpoint ${chainNo}/${DATASET} does not exist`);
  let block = BigInt(stored.cursor_block);
  let revision = BigInt(stored.revision);
  return {
    block: block === NONE ? null : Number(block),
    async save(next) {
      const target = next === null ? NONE : BigInt(next);
      if (target === block) return;
      await moveCheckpoint(db, key, { expect: revision, block: target, hash: null });
      block = target;
      revision += 1n;
    },
  };
}
