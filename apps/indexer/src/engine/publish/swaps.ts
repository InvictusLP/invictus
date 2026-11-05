import type { CandleInterval } from '@invictus/contracts';
import type { CandleRow, InvictusEnv, LiveSwap } from '@invictus/contracts/internal';
import { type LivePort, publishCandle, publishSwaps, type SwapStreamBounds } from '@invictus/data';
import type { DB } from '@invictus/db';
import type { Insertable } from 'kysely';
import type { BatchOutput, SwapEvent } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';

type StoredCandle = Insertable<DB['market.candles_ltf']>;

const swapOf = (swap: SwapEvent): LiveSwap => ({
  id: `${swap.event.block}-${swap.event.logIndex}`,
  time: Math.floor(swap.event.timeMs / 1000),
  amount0: swap.amount0.toString(),
  amount1: swap.amount1.toString(),
  txHash: swap.event.txHash.toLowerCase(),
  sender: swap.sender.toLowerCase(),
});

/** A stored candle as the live topic carries it: the USD values are absent, not zero, as they are in the row. */
const candleOf = (row: StoredCandle): CandleRow => ({
  interval: row.resolution as CandleInterval,
  time: Math.floor((row.bucket as Date).getTime() / 1000),
  quote: { open: String(row.open), high: String(row.high), low: String(row.low), close: String(row.close) },
  volume_token0: String(row.volume0),
  volume_token1: String(row.volume1),
  token0_usd: null,
  token1_usd: null,
  usd_coverage: 'none',
  basis: 'swap',
  trades: row.trades,
});

/**
 * Publishes what a flushed batch changed in each pool's live topic: its swaps on the pool's stream and, per interval,
 * the newest candle the batch wrote, under the revision of the last event that touched the pool. Call it after the
 * commit. A swap or candle already published is recognised by Redis, so a retry shows nowhere twice. At most
 * `concurrency` scripts are in flight.
 */
export async function publishSwapsAndCandles(
  port: LivePort,
  env: InvictusEnv,
  directory: PoolDirectory,
  output: Pick<BatchOutput, 'swaps' | 'touched'>,
  candles: readonly StoredCandle[],
  bounds: SwapStreamBounds,
  concurrency: number,
): Promise<void> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency is a positive integer');
  const idOf = (pool: string) => {
    const record = directory.get(pool);
    if (record === undefined) throw new Error(`pool ${pool} has no row to publish under`);
    return record.poolId;
  };
  const jobs: (() => Promise<unknown>)[] = [];
  const swapsOf = new Map<string, LiveSwap[]>();
  for (const swap of output.swaps) {
    const list = swapsOf.get(swap.pool) ?? [];
    list.push(swapOf(swap));
    swapsOf.set(swap.pool, list);
  }
  for (const [pool, swaps] of swapsOf) jobs.push(() => publishSwaps(port, env, idOf(pool), swaps, bounds));

  const revisionOf = new Map([...output.touched].map(([pool, touched]) => [idOf(pool), touched.revision]));
  const newest = new Map<string, StoredCandle>();
  for (const row of candles) {
    const key = `${row.pool_id}/${row.resolution}`;
    const held = newest.get(key);
    if (held === undefined || (row.bucket as Date) > (held.bucket as Date)) newest.set(key, row);
  }
  for (const row of newest.values()) {
    const revision = revisionOf.get(String(row.pool_id));
    if (revision !== undefined) jobs.push(() => publishCandle(port, env, String(row.pool_id), revision, candleOf(row)));
  }

  for (let i = 0; i < jobs.length; i += concurrency)
    await Promise.all(jobs.slice(i, i + concurrency).map((job) => job()));
}
