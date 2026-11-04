import { type ChainBatch, chainTx, type DB } from '@invictus/db';
import type { Insertable, Kysely } from 'kysely';
import { candleRows, type Decimals } from '../candles/ingest.ts';
import type { BatchOutput } from '../indexing/context.ts';

/** A pool as the store knows it: its row in `market.pools` and the decimals of its two tokens. */
export type PoolRecord = Readonly<Decimals & { poolId: string }>;

/** The pools that have a row, by the pool key the handlers use. */
export type PoolDirectory = ReadonlyMap<string, PoolRecord>;

/** The version of the decoding a row was written with; a change of what a handler stores raises it. */
const DECODER_REV = 1;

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
}>;

export type FlushResult = Readonly<{ swaps: number; unregistered: readonly string[] }>;

const bytes = (hex: string): Buffer => Buffer.from(hex.slice(2), 'hex');

/**
 * Writes a batch in one transaction: swaps, the candles folded from the swaps that were new, the pools' latest state,
 * one outbox row per new swap, and the checkpoint. A pool without a row in `market.pools` is reported and skipped,
 * since nothing can reference it yet. Writing the same batch again inserts nothing and fails on the checkpoint.
 */
export async function flush(input: FlushInput): Promise<FlushResult> {
  const { db, chainNo, expect, tip, output, directory } = input;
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
      event_ordinal: 0,
      block_number: String(event.block),
      tx_index: event.txIndex,
      event_index: event.logIndex,
      pool_id: record.poolId,
      amount0: swap.amount0.toString(),
      amount1: swap.amount1.toString(),
      sqrt_price: swap.sqrtPrice.toString(),
      tick: swap.tick,
      liquidity: swap.liquidity.toString(),
      fee_ppb: swap.feePpb === null ? null : swap.feePpb.toString(),
      sender: bytes(swap.sender),
      decoder_rev: DECODER_REV,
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
      fee_ppb: draft.feePpb?.toString() ?? null,
      extra: draft.extra,
      revision: touched.revision.toString(),
    });
  }

  const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
  const batch: ChainBatch = {
    checkpoint: { chainNo, dataset: 'swaps', expect, block: tip.block, hash: tip.hash },
    swaps,
    poolStates,
    fold: async (inserted, trx) => ({
      candles: await candleRows(inserted, trx, (pool) => byId.get(pool)),
      outbox: inserted.map((swap) => ({
        topic: 'swap',
        key: `${swap.pool_id}/${swap.block_number}`,
        payload: { poolId: String(swap.pool_id), blockNumber: String(swap.block_number) },
      })),
    }),
  };
  await chainTx(db, batch);
  return { swaps: swaps.length, unregistered: [...unregistered] };
}
