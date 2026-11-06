import type { CandleInterval } from '@invictus/contracts';
import type { CandleRow, InvictusEnv, LiveSwap } from '@invictus/contracts/internal';
import { type LivePort, publishCandle, publishSwaps, type SwapStreamBounds } from '@invictus/data';
import type { DB } from '@invictus/db';
import type { Insertable } from 'kysely';
import type { BatchOutput, SwapEvent } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';

/** A stored candle row, whatever its table: what the live topic carries of it. */
export type StoredCandle = Pick<
  Insertable<DB['market.candles_ltf']>,
  'pool_id' | 'resolution' | 'bucket' | 'open' | 'high' | 'low' | 'close' | 'volume0' | 'volume1' | 'trades'
>;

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

/** What one pool's live topic is given: its swaps (oldest first), its candles and the revision they are published under. */
export type LivePool = Readonly<{
  poolId: string;
  revision: bigint | undefined;
  swaps: readonly LiveSwap[];
  candles: readonly StoredCandle[];
}>;

/**
 * Publishes each pool's swaps to its stream and, per interval, its newest candle under `revision`. A swap or candle
 * already published is recognised by Redis, so a retry shows nowhere twice; `republish` sends the swaps the stream
 * already holds too. At most `concurrency` scripts are in flight.
 */
export async function publishLive(
  port: LivePort,
  env: InvictusEnv,
  pools: readonly LivePool[],
  bounds: SwapStreamBounds,
  concurrency: number,
  republish = false,
): Promise<void> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency is a positive integer');
  const jobs: (() => Promise<unknown>)[] = [];
  for (const { poolId, revision, swaps, candles } of pools) {
    if (swaps.length > 0) jobs.push(() => publishSwaps(port, env, poolId, swaps, bounds, republish));
    const newest = new Map<string, StoredCandle>();
    for (const row of candles) {
      const held = newest.get(row.resolution);
      if (held === undefined || (row.bucket as Date) > (held.bucket as Date)) newest.set(row.resolution, row);
    }
    if (revision !== undefined)
      for (const row of newest.values()) jobs.push(() => publishCandle(port, env, poolId, revision, candleOf(row)));
  }
  for (let i = 0; i < jobs.length; i += concurrency)
    await Promise.all(jobs.slice(i, i + concurrency).map((job) => job()));
}

/**
 * Publishes what a flushed batch changed in each pool's live topic: its swaps and the newest candle per interval the
 * batch wrote, under the revision of the last event that touched the pool. Call it after the commit.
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
  const idOf = (pool: string) => {
    const record = directory.get(pool);
    if (record === undefined) throw new Error(`pool ${pool} has no row to publish under`);
    return record.poolId;
  };
  const pools = new Map<string, { swaps: LiveSwap[]; candles: StoredCandle[] }>();
  const poolOf = (poolId: string) => {
    const held = pools.get(poolId) ?? { swaps: [], candles: [] };
    pools.set(poolId, held);
    return held;
  };
  for (const swap of output.swaps) poolOf(idOf(swap.pool)).swaps.push(swapOf(swap));
  for (const row of candles) poolOf(String(row.pool_id)).candles.push(row);
  const revisions = new Map([...output.touched].map(([pool, touched]) => [idOf(pool), touched.revision]));
  return publishLive(
    port,
    env,
    [...pools].map(([poolId, held]) => ({ poolId, revision: revisions.get(poolId), ...held })),
    bounds,
    concurrency,
  );
}
