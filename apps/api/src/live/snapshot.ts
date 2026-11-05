import type { CandleInterval, PoolLiveState } from '@invictus/contracts';
import type { InvictusEnv } from '@invictus/contracts/internal';
import { type LivePort, readPoolFields } from '@invictus/data';

/** A pool's live state as Redis holds it, with the source revisions it reflects. */
export type Snapshot = {
  readonly state: PoolLiveState;
  readonly asOf: number;
  /** The event writer's revision and the read writer's: they order the deltas of each. */
  readonly event: bigint;
  readonly read: bigint;
  /** The pool's published `sqrtPrice`, if any. */
  readonly sqrtPrice: string | undefined;
};

/** A revision is `height · 2³² + position`; the block height is what a client can hold exactly. */
export const heightOf = (revision: bigint): number => Number(revision >> 32n);

const unserved = (what: string) => ({
  status: 'unavailable' as const,
  reason: `${what} is not served on the live stream yet`,
});

/**
 * The state a new watcher starts from, read from the pool's warm hash; undefined when Redis holds nothing for the pool.
 * Only the liquidity revision is derived from what the producers publish today: price, USD price and the candle are
 * `unavailable` and the swaps empty until a producer feeds them, never invented.
 */
export async function readSnapshot(
  port: LivePort,
  env: InvictusEnv,
  poolId: string,
  interval: CandleInterval,
  asOf: number,
): Promise<Snapshot | undefined> {
  const [[rev, readRev, sqrtPrice]] = [
    (await readPoolFields(port, env, [poolId], ['rev', 'readRev', 'sqrtPrice'])).get(poolId) ?? [null, null, null],
  ];
  if (rev === null && readRev === null) return undefined;
  const event = BigInt(rev ?? 0);
  return {
    state: {
      price: unserved('The price'),
      priceUsd: unserved('The USD price'),
      interval,
      candle: { time: asOf, kind: 'missing', coverage: 'missing', reason: 'no-data' },
      swaps: [],
      liquidityRevision: heightOf(event),
    },
    asOf,
    event,
    read: BigInt(readRev ?? 0),
    sqrtPrice: sqrtPrice ?? undefined,
  };
}
