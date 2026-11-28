import { type ChainBatch, chainTx, type DB } from '@invictus/db';
import { type Insertable, type Kysely, sql } from 'kysely';
import { coverageSpans } from '../candles/coverage.ts';
import { candleRows, type Decimals } from '../candles/ingest.ts';
import type { BatchOutput } from '../indexing/context.ts';
import { foldDepth } from './depth.ts';

/**
 * A pool as the store knows it: its row in `market.pools`, the decimals of its two tokens, `null` until known, and a
 * bin pool's step.
 */
type PoolRecord = Readonly<{
  poolId: string;
  decimals0: number | null;
  decimals1: number | null;
  binStep?: number | null;
  /** An oracle pool's and a stable-curve pool's swaps are priced by their own amounts. */
  byAmounts?: boolean;
}>;

/** What prices a pool's swaps: its tokens' decimals, or nothing while either is unknown (its candles wait). */
export const decimalsOf = (record: PoolRecord | undefined): Decimals | undefined =>
  record === undefined || record.decimals0 === null || record.decimals1 === null
    ? undefined
    : {
        decimals0: record.decimals0,
        decimals1: record.decimals1,
        binStep: record.binStep ?? null,
        byAmounts: record.byAmounts === true,
      };

/** The pools that have a row, by the pool key the handlers use. */
export type PoolDirectory = ReadonlyMap<string, PoolRecord>;

/** The version of the decoding a row was written with; a change of what a handler stores raises it. */
const DECODER_REV = 1;

/** What a flush stored: the swaps it was given and the candle rows its fold wrote. */
export type Flushed = Readonly<{ swaps: number; candles: readonly Insertable<DB['market.candles_ltf']>[] }>;

export type FlushInput = Readonly<{
  db: Kysely<DB>;
  /** `network.chains.chain_no` of the chain. */
  chainNo: number;
  /** The checkpoint revision the writer holds; another writer that moved it makes the flush fail. */
  expect: bigint;
  /** The last block of the batch and its hash. */
  tip: Readonly<{ block: bigint; hash: Buffer }>;
  output: BatchOutput;
  directory: PoolDirectory;
  /** Blocks a reorg can reach: liquidity changes older than the tip by more are not kept. */
  forkBound: number;
}>;

const bytes = (hex: string): Buffer => Buffer.from(hex.slice(2), 'hex');

/**
 * Writes a batch in one transaction: swaps, the candles folded from the swaps that were new, the pools' latest state,
 * the liquidity changes and the distributions they move, one outbox row per new swap, and the checkpoint. A swap of a pool whose decimals are unknown is stored without its
 * candles, which are folded when the decimals are known. A batch that touches a pool without a row in `market.pools` is
 * rejected before anything is written, so the checkpoint never moves past a swap that was dropped; the caller registers
 * the pool and retries. Writing the same batch again inserts nothing and fails on the checkpoint. Returns the number
 * of swaps offered and the candle rows the fold wrote, for the caller to publish once the transaction has committed.
 */
export async function flush(input: FlushInput): Promise<Flushed> {
  const { db, chainNo, expect, tip, output, directory, forkBound } = input;
  const unregistered = new Set<string>();
  type Swaps = DB['market.swaps'];
  const swaps: Insertable<Swaps>[] = [];
  for (const swap of output.swaps) {
    const record = directory.get(swap.pool);
    if (record === undefined) {
      unregistered.add(swap.pool);
      continue;
    }
    const { event } = swap;
    swaps.push({
      chain_no: chainNo,
      block_time: new Date(event.timeMs),
      block_hash: bytes(event.blockHash),
      tx_hash: bytes(event.txHash),
      // Reserve zero for rows written before log identities were preserved.
      event_ordinal: event.logIndex + 1,
      block_number: String(event.block),
      tx_index: event.txIndex,
      event_index: event.logIndex,
      pool_id: record.poolId,
      amount0: swap.amount0.toString(),
      amount1: swap.amount1.toString(),
      sqrt_price: swap.sqrtPrice?.toString() ?? null,
      tick: swap.tick ?? null,
      liquidity: swap.liquidity?.toString() ?? null,
      active_bin_id: swap.activeBinId ?? null,
      reserve0: swap.reserve0?.toString() ?? null,
      reserve1: swap.reserve1?.toString() ?? null,
      fee_ppb: swap.feePpb === null ? null : swap.feePpb.toString(),
      sender: bytes(swap.sender),
      decoder_rev: DECODER_REV,
    });
  }

  // A change older than the kept window could be one already folded and pruned, which a repair would count twice.
  const keepFrom = tip.block > BigInt(forkBound) ? tip.block - BigInt(forkBound) : 0n;
  const changes: Insertable<DB['market.pool_depth_changes']>[] = [];
  for (const change of output.liquidity) {
    const record = directory.get(change.pool);
    if (record === undefined) {
      unregistered.add(change.pool);
      continue;
    }
    if (BigInt(change.event.block) < keepFrom) continue;
    changes.push({
      pool_id: record.poolId,
      chain_no: chainNo,
      block_number: String(change.event.block),
      event_index: change.event.logIndex,
      tick_lower: change.tickLower,
      tick_upper: change.tickUpper,
      liquidity_delta: change.liquidityDelta.toString(),
    });
  }

  const poolStates: Insertable<DB['market.pool_state']>[] = [];
  for (const [pool, touched] of output.touched) {
    const record = directory.get(pool);
    if (record === undefined) {
      unregistered.add(pool);
      continue;
    }
    const { draft } = touched;
    poolStates.push({
      pool_id: record.poolId,
      block_number: String(touched.block),
      block_time: new Date(touched.timeMs),
      sqrt_price: draft.sqrtPrice?.toString() ?? null,
      tick: draft.tick,
      liquidity: draft.liquidity?.toString() ?? null,
      active_bin_id: draft.activeBinId,
      reserve0: draft.reserve0?.toString() ?? null,
      reserve1: draft.reserve1?.toString() ?? null,
      fee_ppb: draft.feePpb?.toString() ?? null,
      extra: draft.extra,
      revision: touched.revision.toString(),
    });
  }

  if (unregistered.size > 0) throw new Error(`pools without a row: ${[...unregistered].join(', ')}`);

  let candles: Insertable<DB['market.candles_ltf']>[] = [];
  const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
  const batch: ChainBatch = {
    checkpoint: { chainNo, dataset: 'swaps', expect, block: tip.block, hash: tip.hash },
    swaps,
    poolStates,
    depth: { changes, keepFrom, fold: (inserted, trx) => foldDepth(trx, inserted) },
    fold: async (inserted, trx) => {
      const reserves = (output.reserves ?? []).flatMap(({ pool, event, reserve0, reserve1 }) => {
        const record = directory.get(pool);
        if (record === undefined) return [];
        return [
          {
            pool_id: record.poolId,
            chain_no: chainNo,
            block_number: String(event.block),
            event_index: event.logIndex,
            block_time: new Date(event.timeMs),
            reserve0: reserve0.toString(),
            reserve1: reserve1.toString(),
          },
        ];
      });
      if (reserves.length > 0)
        await trx
          .insertInto('market.pool_reserves')
          .values(reserves)
          .onConflict((oc) => oc.columns(['pool_id', 'block_number', 'event_index']).doNothing())
          .execute();
      // Keep every reachable Sync plus the last one before the window as the rollback baseline.
      await sql`DELETE FROM market.pool_reserves old WHERE old.chain_no = ${chainNo}
        AND old.block_number < ${keepFrom.toString()}::bigint
        AND EXISTS (SELECT 1 FROM market.pool_reserves newer WHERE newer.pool_id = old.pool_id
          AND newer.block_number < ${keepFrom.toString()}::bigint
          AND (newer.block_number, newer.event_index) > (old.block_number, old.event_index))`.execute(trx);
      candles = await candleRows(inserted, trx, (pool) => decimalsOf(byId.get(pool)));
      return {
        candles,
        coverage: coverageSpans(inserted),
        outbox: inserted.map((swap) => ({
          topic: 'swap',
          key: `${swap.pool_id}/${swap.block_number}`,
          payload: { poolId: String(swap.pool_id), blockNumber: String(swap.block_number) },
        })),
      };
    },
  };
  await chainTx(db, batch);
  return { swaps: swaps.length, candles };
}
