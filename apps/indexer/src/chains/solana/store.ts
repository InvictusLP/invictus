import { type ChainBatch, chainTx, type DB, moveCheckpoint } from '@invictus/db';
import { fromBase58 } from '@invictus/protocols';
import type { Insertable, Kysely } from 'kysely';
import { coverageSpans } from '../../engine/candles/coverage.ts';
import { candleRows } from '../../engine/candles/ingest.ts';
import { decimalsOf, type PoolDirectory } from '../../engine/store/flush.ts';
import type { CompletedSignature } from './source.ts';
import type { SolanaSwap } from './swaps.ts';

/** The version of the decoding a row was written with; a change of what is stored raises it. */
const DECODER_REV = 1;

/** A Q64.64 square-root price as the Q96 the tick pools keep: shifted left 32 bits, exact. */
const Q64_TO_Q96 = 32n;

/** A swap with the block it landed in: the hash and time the row is keyed by, which the signature does not give. */
export type StoredSwap = SolanaSwap & Readonly<{ blockHash: Uint8Array; timeMs: number }>;

export type WriteSwapsInput = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  /** The pool's address: its checkpoint is scoped by it, and every swap is of this pool. */
  pool: string;
  /** The checkpoint revision the writer holds; another writer that moved it makes the write fail. */
  expect: bigint;
  /** The newest signature fully handled: the checkpoint holds it, and the next poll asks for what comes after it. */
  advance: CompletedSignature;
  swaps: readonly StoredSwap[];
  directory: PoolDirectory;
}>;

const bytes = (text: string, length: number): Buffer => {
  const decoded = fromBase58(text);
  if (decoded === undefined || decoded.length !== length) throw new Error(`not a ${length}-byte base58 value`);
  return Buffer.from(decoded);
};

/**
 * Stores one pool's swaps in one transaction with the pool's checkpoint (its cursor signature): a swap is keyed by its signature and ordinal, so
 * a replay inserts nothing, and only the swaps that were new are folded into candles. A figure the event did not carry
 * stays null. A swap that names no price (no square-root price, no active bin and no reserves left) is refused, since one unpriced row stops the candles of its minute: nothing is priced by a guess. A swap
 * of a pool with no row is refused too. Both refuse before anything is written, so the checkpoint never passes them.
 */
export async function writeSolanaSwaps(input: WriteSwapsInput): Promise<number> {
  const { db, chainNo, pool, expect, advance, swaps, directory } = input;
  const checkpoint = {
    chainNo,
    dataset: 'swaps',
    scope: pool,
    expect,
    block: BigInt(advance.slot),
    hash: bytes(advance.signature, 64),
  };
  if (swaps.length === 0) {
    await moveCheckpoint(db, checkpoint, checkpoint);
    return 0;
  }
  const unregistered = new Set<string>();
  const unpriced: string[] = [];
  const rows: Insertable<DB['market.swaps']>[] = [];
  for (const swap of swaps) {
    const record = directory.get(swap.pool);
    if (record === undefined) {
      unregistered.add(swap.pool);
      continue;
    }
    if (swap.sqrtPrice === null && swap.reserve0 === null && !(swap.activeBinId !== null && record.binStep != null))
      unpriced.push(`${swap.signature}/${swap.ordinal}`);
    rows.push({
      chain_no: chainNo,
      block_time: new Date(swap.timeMs),
      block_hash: Buffer.from(swap.blockHash),
      tx_hash: bytes(swap.signature, 64),
      event_ordinal: swap.ordinal,
      block_number: String(swap.slot),
      tx_index: 0,
      event_index: swap.ordinal,
      pool_id: record.poolId,
      amount0: swap.amount0.toString(),
      amount1: swap.amount1.toString(),
      sqrt_price: swap.sqrtPrice === null ? null : (swap.sqrtPrice << Q64_TO_Q96).toString(),
      tick: swap.tick,
      liquidity: swap.liquidity === null ? null : swap.liquidity.toString(),
      active_bin_id: swap.activeBinId,
      reserve0: swap.reserve0 === null ? null : swap.reserve0.toString(),
      reserve1: swap.reserve1 === null ? null : swap.reserve1.toString(),
      fee_ppb: swap.feePpb === null ? null : swap.feePpb.toString(),
      sender: swap.sender === null ? null : bytes(swap.sender, 32),
      decoder_rev: DECODER_REV,
    });
  }
  if (unpriced.length > 0) throw new Error(`swaps with no price: ${unpriced.join(', ')}`);
  if (unregistered.size > 0) throw new Error(`pools without a row: ${[...unregistered].join(', ')}`);

  const byId = new Map([...directory.values()].map((record) => [record.poolId, record]));
  const batch: ChainBatch = {
    checkpoint,
    swaps: rows,
    poolStates: [],
    fold: async (inserted, trx) => ({
      candles: await candleRows(inserted, trx, (pool) => decimalsOf(byId.get(pool))),
      coverage: coverageSpans(inserted),
      outbox: inserted.map((swap) => ({
        topic: 'swap',
        key: `${swap.pool_id}/${swap.block_number}`,
        payload: { poolId: String(swap.pool_id), blockNumber: String(swap.block_number) },
      })),
    }),
  };
  await chainTx(db, batch);
  return rows.length;
}
