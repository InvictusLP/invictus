import { type CandleInterval, type PoolLiveState, SWAP_LIMIT } from '@invictus/contracts';
import { candleKey, candleRow, type InvictusEnv, liveSwap, swapStreamKey } from '@invictus/contracts/internal';
import { type LivePort, readPoolFields } from '@invictus/data';
import { type Profile, wireCandle, wireSwap } from './wire.ts';

/** A pool's live state as Redis holds it, with the source revisions it reflects. */
export type Snapshot = {
  readonly state: PoolLiveState;
  readonly asOf: number;
  /** The event writer's revision and the read writer's: they order the deltas of each. */
  readonly event: bigint;
  readonly read: bigint;
  /** The revision of the candle the state holds, and the id of the newest swap it holds. */
  readonly candle: bigint;
  readonly swap: string | undefined;
  /** The pool's published `sqrtPrice`, if any. */
  readonly sqrtPrice: string | undefined;
};

/** A revision is `height · 2³² + position`; the block height is what a client can hold exactly. */
export const heightOf = (revision: bigint): number => Number(revision >> 32n);

/** Whether the swap id `a` (`<block>-<log index>`) comes after `b`. */
export function after(a: string, b: string): boolean {
  const [blockA = 0, indexA = 0] = a.split('-').map(Number);
  const [blockB = 0, indexB = 0] = b.split('-').map(Number);
  return blockA !== blockB ? blockA > blockB : indexA > indexB;
}

export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const unserved = (what: string) => ({
  status: 'unavailable' as const,
  reason: `${what} is not served on the live stream yet`,
});

/**
 * The state a new watcher starts from, read from the pool's warm hash, its stream of swaps and its candle at `interval`;
 * undefined when Redis holds nothing for the pool. The price and the USD price are `unavailable` until a producer feeds
 * them, and a candle or swaps not held are missing or absent, never invented.
 */
export async function readSnapshot(
  port: LivePort,
  env: InvictusEnv,
  profile: Profile,
  interval: CandleInterval,
  asOf: number,
): Promise<Snapshot | undefined> {
  const [[rev, readRev, sqrtPrice]] = [
    (await readPoolFields(port, env, [profile.poolId], ['rev', 'readRev', 'sqrtPrice'])).get(profile.poolId) ?? [
      null,
      null,
      null,
    ],
  ];
  if (rev === null && readRev === null) return undefined;
  const event = BigInt(rev ?? 0);
  const [entries, held] = (await Promise.all([
    port.command(['XREVRANGE', swapStreamKey(env, profile.poolId), '+', '-', 'COUNT', String(SWAP_LIMIT)]),
    port.command(['HMGET', candleKey(env, profile.poolId, interval), 'rev', 'json']),
  ])) as [[string, string[]][] | null, [string | null, string | null]];
  const stored = (entries ?? []).flatMap(([, [, json = '']]) => {
    const parsed = liveSwap.safeParse(parseJson(json));
    return parsed.success ? [parsed.data] : [];
  });
  const candle = candleRow.safeParse(parseJson(held[1] ?? ''));
  return {
    state: {
      price: unserved('The price'),
      priceUsd: unserved('The USD price'),
      interval,
      candle: candle.success
        ? wireCandle(candle.data, profile)
        : { time: asOf, kind: 'missing', coverage: 'missing', reason: 'no-data' },
      swaps: stored.flatMap((swap) => wireSwap(swap, profile) ?? []),
      liquidityRevision: heightOf(event),
    },
    asOf,
    event,
    read: BigInt(readRev ?? 0),
    candle: candle.success ? BigInt(held[0] ?? 0) : 0n,
    swap: stored[0]?.id,
    sqrtPrice: sqrtPrice ?? undefined,
  };
}
