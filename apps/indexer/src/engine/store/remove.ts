import { revisionOf } from '@invictus/data';
import {
  addLiquidityAfterSwap,
  type DB,
  deleteCandles,
  deleteSwapsByEvent,
  latestSwaps,
  moveCheckpoint,
  type PoolRewind,
  recordInvalidations,
  rewindPoolStates,
  upsertCandles,
} from '@invictus/db';
import type { Kysely } from 'kysely';
import type { StoredEvent } from '../audit/compare.ts';
import { candleRows } from '../candles/ingest.ts';
import { decimalsOf, type PoolDirectory } from './flush.ts';
import { staleCandles } from './rollback.ts';

export type RemoveInput = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  /** The checkpoint the writer holds; the removal moves its revision, so a writer that lost the lease fails here. */
  checkpoint: Readonly<{ revision: bigint; block: bigint; hash: Buffer | null }>;
  /** The blocks the events lie in. */
  range: Readonly<{ from: bigint; to: bigint }>;
  events: readonly StoredEvent[];
  directory: PoolDirectory;
  /**
   * The oldest block whose liquidity changes the log still holds. A pool rewound to a swap older than this cannot have
   * the liquidity changes after that swap added back (they were pruned), so its liquidity is left unknown, not guessed.
   */
  depthKeptFrom: bigint;
}>;

/**
 * Deletes swaps the chain does not hold, in one transaction: the candles they fed are refolded from the swaps that
 * remain (the fold `flush` uses), and a pool whose newest swap was removed takes the state of its newest remaining
 * swap (its liquidity unknown when the changes after that swap are past the log). Another swap of the pool already moved its state past a removed one, so that state is left. Doing it again
 * deletes nothing. Returns the pools it changed, for the caller to publish again.
 */
export async function removeSwaps(input: RemoveInput): Promise<readonly string[]> {
  const { db, chainNo, checkpoint, range, events, directory, depthKeptFrom } = input;
  const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
  return db.transaction().execute(async (trx) => {
    await moveCheckpoint(
      trx,
      { chainNo, dataset: 'swaps' },
      { expect: checkpoint.revision, block: checkpoint.block, hash: checkpoint.hash },
    );
    const deleted = await deleteSwapsByEvent(
      trx,
      chainNo,
      range,
      events.map((event) => ({ blockHash: event.blockHash.slice(2).toLowerCase(), logIndex: event.logIndex })),
    );
    if (deleted.length === 0) return [];
    await deleteCandles(trx, staleCandles(deleted));
    await upsertCandles(trx, await candleRows(deleted, trx, (pool) => decimalsOf(byId.get(pool))));

    // One pass: the newest deleted swap of each pool, so the cost is the number of deleted swaps, not pools times it.
    const newestOf = new Map<string, (typeof deleted)[number]>();
    for (const swap of deleted) {
      const pool = String(swap.pool_id);
      const held = newestOf.get(pool);
      if (
        held === undefined ||
        revisionOf(Number(swap.block_number), swap.event_index) >
          revisionOf(Number(held.block_number), held.event_index)
      )
        newestOf.set(pool, swap);
    }
    const pools = [...newestOf.keys()];
    const latest = new Map((await latestSwaps(trx, pools)).map((swap) => [String(swap.pool_id), swap]));
    const rewinds: PoolRewind[] = [];
    for (const pool of pools) {
      const newest = newestOf.get(pool) as (typeof deleted)[number];
      const kept = latest.get(pool);
      if (
        kept !== undefined &&
        revisionOf(Number(kept.block_number), kept.event_index) >
          revisionOf(Number(newest.block_number), newest.event_index)
      )
        continue;
      rewinds.push(
        kept === undefined
          ? {
              pool_id: pool,
              block_number: String(newest.block_number),
              sqrt_price: null,
              tick: null,
              liquidity: null,
              reserve0: null,
              reserve1: null,
              active_bin_id: null,
              revision: revisionOf(Number(newest.block_number), 0).toString(),
            }
          : {
              pool_id: pool,
              block_number: String(kept.block_number),
              block_time: kept.block_time,
              sqrt_price: kept.sqrt_price,
              tick: kept.tick,
              reserve0: kept.reserve0,
              reserve1: kept.reserve1,
              active_bin_id: kept.active_bin_id,
              // Known only while the changes after the swap are still in the log to add back.
              liquidity: BigInt(kept.block_number) >= depthKeptFrom ? kept.liquidity : null,
              revision: revisionOf(Number(kept.block_number), kept.event_index).toString(),
            },
      );
    }
    // A deletion can reach swaps outside the live window: the pool's whole stream is rebuilt, committed with the deletion.
    await recordInvalidations(
      trx,
      chainNo,
      pools.map((poolId) => ({ poolId, block: null })),
    );
    await rewindPoolStates(trx, rewinds);
    await addLiquidityAfterSwap(
      trx,
      rewinds.filter((rewind) => rewind.liquidity !== null).map((rewind) => rewind.pool_id),
    );
    return pools;
  });
}
