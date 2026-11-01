import type { Insertable, Kysely, Transaction } from 'kysely';
import { upsertCandles } from './queries/market/candles.ts';
import { upsertPoolStates } from './queries/market/pool-state.ts';
import { insertSwaps, type SwapRow } from './queries/market/swaps.ts';
import { type CheckpointKey, moveCheckpoint } from './queries/network/checkpoints.ts';
import { insertOutbox } from './queries/system/outbox.ts';
import type { Candles, DB, Outbox, PoolState, Swaps } from './schema.ts';

/** What the fold derives from the swaps a batch newly inserted. */
export interface Folded {
  candles: readonly Insertable<Candles>[];
  outbox: readonly Pick<Insertable<Outbox>, 'topic' | 'key' | 'payload'>[];
}

export interface ChainBatch {
  checkpoint: CheckpointKey & { expect: bigint; block: bigint; hash: Buffer | null };
  swaps: readonly Insertable<Swaps>[];
  /** One state per pool the batch touched; it replaces the stored one only when its revision is higher. */
  poolStates: readonly Insertable<PoolState>[];
  /**
   * Called with the swaps that were new, never with a replayed one, and with the transaction so it can read what is
   * stored. Its result is written in the same transaction.
   */
  fold: (inserted: SwapRow[], trx: Transaction<DB>) => Promise<Folded>;
}

/**
 * One transaction per batch. The checkpoint moves first by compare-and-swap, which also takes its row lock, so a
 * second writer of the same cursor waits and then fails with `CasError` before it writes anything; any failure rolls
 * every write back. Applying the same batch again inserts no swap, folds nothing and throws `CasError`.
 */
export const chainTx = (db: Kysely<DB>, batch: ChainBatch): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await moveCheckpoint(trx, batch.checkpoint, batch.checkpoint);
    const inserted = await insertSwaps(trx, batch.swaps);
    const folded = await batch.fold(inserted, trx);
    await upsertCandles(trx, folded.candles);
    await upsertPoolStates(trx, batch.poolStates);
    await insertOutbox(trx, folded.outbox);
  });
