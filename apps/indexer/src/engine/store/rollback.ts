import type { CandleInterval } from '@invictus/contracts';
import { bucketStart, revisionOf } from '@invictus/data';
import {
  addLiquidityAfterSwap,
  type CandleKey,
  type DB,
  deleteCandles,
  deleteDepthChangesAbove,
  deletePoolsAbove,
  deleteSwapsAbove,
  latestSwaps,
  moveCheckpoint,
  type PoolRewind,
  rewindPoolDepths,
  rewindPoolStates,
  type SwapRow,
  takeLiquidityBack,
  upsertCandles,
} from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import { candleRows } from '../candles/ingest.ts';
import { undoDepth } from './depth.ts';
import { decimalsOf, type PoolDirectory } from './flush.ts';

/** The resolutions the indexer stores; a deleted swap touches the bucket of each that holds it. */
const RESOLUTIONS = ['1m', '5m', '15m', '30m', '1h', '1d'] as const satisfies readonly CandleInterval[];

/** The candle of each resolution that holds one of `swaps`: what a deletion of them leaves to be folded again. */
export function staleCandles(swaps: readonly SwapRow[]): CandleKey[] {
  const stale = new Map<string, CandleKey>();
  for (const swap of swaps)
    for (const resolution of RESOLUTIONS) {
      const bucket = bucketStart(Math.floor(swap.block_time.getTime() / 1000), resolution);
      stale.set(`${swap.pool_id}/${resolution}/${bucket}`, {
        pool_id: String(swap.pool_id),
        resolution,
        bucket: new Date(bucket * 1000),
      });
    }
  return [...stale.values()];
}

export type RollbackInput = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  /** The checkpoint revision the writer holds; another writer that moved it makes the rollback fail. */
  expect: bigint;
  /** The fork point: the highest committed block that is still canonical. */
  to: Readonly<{ block: bigint; hash: Buffer }>;
  directory: PoolDirectory;
}>;

/**
 * Undoes every block above the fork point in one transaction: the checkpoint moves back by compare-and-swap, the swaps
 * above it go, the candles they fed are refolded from the swaps that remain, and each affected pool takes the state of
 * its latest remaining swap or Sync, and the liquidity changes above it are taken back out of each distribution. A pool left with no swap has no price, tick or liquidity until its next swap: unknown, not
 * the last orphaned value. Returns the pools it changed, for the caller to publish again.
 */
export async function rollback(input: RollbackInput): Promise<readonly string[]> {
  const { db, chainNo, expect, to, directory } = input;
  const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
  return db.transaction().execute(async (trx) => {
    await moveCheckpoint(trx, { chainNo, dataset: 'swaps' }, { expect, block: to.block, hash: to.hash });
    const deleted = await deleteSwapsAbove(trx, chainNo, to.block);
    const syncs = await trx
      .deleteFrom('market.pool_reserves')
      .where('chain_no', '=', chainNo)
      .where('block_number', '>', to.block.toString())
      .returningAll()
      .execute();
    const affected = [...deleted, ...syncs];
    const unknown = new Set(affected.map((swap) => String(swap.pool_id)).filter((pool) => !byId.has(pool)));
    if (unknown.size > 0) throw new Error(`pools without a row: ${[...unknown].join(', ')}`);
    const pools = [...new Set(affected.map((swap) => String(swap.pool_id)))];

    await deleteCandles(trx, staleCandles(deleted));
    await upsertCandles(trx, await candleRows(deleted, trx, (pool) => decimalsOf(byId.get(pool))));

    const latest = new Map((await latestSwaps(trx, pools)).map((swap) => [String(swap.pool_id), swap]));
    const retained =
      pools.length === 0
        ? []
        : await trx
            .selectFrom('market.pool_reserves')
            .selectAll()
            .distinctOn('pool_id')
            .where('pool_id', 'in', pools)
            .orderBy('pool_id')
            .orderBy('block_number', 'desc')
            .orderBy('event_index', 'desc')
            .execute();
    const reserves = new Map(retained.map((row) => [String(row.pool_id), row]));
    const rewinds: PoolRewind[] = pools.map((pool) => {
      const swap = latest.get(pool);
      const sync = reserves.get(pool);
      if (
        sync !== undefined &&
        (swap === undefined ||
          revisionOf(Number(sync.block_number), sync.event_index) >
            revisionOf(Number(swap.block_number), swap.event_index))
      ) {
        return {
          pool_id: pool,
          block_number: String(sync.block_number),
          block_time: sync.block_time,
          sqrt_price: null,
          tick: null,
          liquidity: null,
          reserve0: sync.reserve0,
          reserve1: sync.reserve1,
          active_bin_id: null,
          revision: revisionOf(Number(sync.block_number), sync.event_index).toString(),
        };
      }
      return swap === undefined
        ? {
            pool_id: pool,
            block_number: to.block.toString(),
            sqrt_price: null,
            tick: null,
            liquidity: null,
            reserve0: null,
            reserve1: null,
            active_bin_id: null,
            revision: revisionOf(Number(to.block), 0).toString(),
          }
        : {
            pool_id: pool,
            block_number: String(swap.block_number),
            block_time: swap.block_time,
            sqrt_price: swap.sqrt_price,
            tick: swap.tick,
            liquidity: swap.liquidity,
            reserve0: swap.reserve0,
            reserve1: swap.reserve1,
            active_bin_id: swap.active_bin_id,
            revision: revisionOf(Number(swap.block_number), swap.event_index).toString(),
          };
    });
    await rewindPoolStates(trx, rewinds);
    const removed = await deleteDepthChangesAbove(trx, chainNo, to.block);
    await addLiquidityAfterSwap(trx, [...latest.keys()]);
    await rewindPoolDepths(trx, await undoDepth(trx, removed, to.block));
    // A pool whose only orphaned events moved liquidity has no swap to take its state from: its active liquidity
    // gives back what the orphaned changes added, and its revision returns to the fork point so the next event writes.
    const onlyLiquidity = removed.filter((change) => !pools.includes(String(change.pool_id)));
    await takeLiquidityBack(trx, onlyLiquidity, to.block, revisionOf(Number(to.block), 0));
    const created = (
      await sql<{ pool_id: string }>`
      SELECT pool_id::text AS pool_id FROM market.pools
      WHERE chain_no = ${chainNo} AND created_block > ${to.block.toString()}::bigint`.execute(trx)
    ).rows;
    const invalidated = [
      ...new Set([
        ...pools,
        ...onlyLiquidity.map((change) => String(change.pool_id)),
        ...created.map((row) => row.pool_id),
      ]),
    ];
    if (invalidated.length > 0)
      await trx
        .insertInto('market.pool_invalidations')
        .values(invalidated.map((pool_id) => ({ chain_no: chainNo, pool_id, block_number: to.block.toString() })))
        .onConflict((oc) =>
          oc.columns(['chain_no', 'pool_id']).doUpdateSet({
            block_number: sql`least(pool_invalidations.block_number, excluded.block_number)`,
          }),
        )
        .execute();
    await deletePoolsAbove(trx, chainNo, to.block);
    return invalidated;
  });
}
