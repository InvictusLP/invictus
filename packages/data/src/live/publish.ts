import { SWAP_LIMIT } from '@invictus/contracts';
import {
  type CandleRow,
  candleKey,
  type InvictusEnv,
  type LiveSwap,
  type PoolTopicPayload,
  poolKey,
  swapStreamKey,
  topicChannel,
} from '@invictus/contracts/internal';
import type { LiveCall, LivePort } from './port.ts';
import { padRevision } from './revision.ts';
import { SET_IF_NEWER } from './scripts/set-if-newer.ts';
import { SWAPS_ADD } from './scripts/swaps-add.ts';
import { SWAPS_ROLLBACK } from './scripts/swaps-rollback.ts';

/** The call `publishPoolDelta` makes, for a pipeline that publishes many pools in one round trip. */
export const publishPoolDeltaCall = (
  env: InvictusEnv,
  pool: string,
  payload: PoolTopicPayload,
): Extract<LiveCall, { script: string }> => {
  const [revisionField, revision] = payload.writer === 'event' ? ['rev', payload.rev] : ['readRev', payload.readRev];
  const pairs = Object.entries(payload.fields).flat();
  return {
    script: SET_IF_NEWER,
    keys: [poolKey(env, pool)],
    args: [
      topicChannel(env, `pool/${pool}`),
      JSON.stringify(payload),
      revisionField,
      padRevision(BigInt(revision)),
      ...pairs,
    ],
  };
};

/**
 * Stores a pool's live fields under their writer's revision and, only if they were newer than what was held, pushes
 * the delta on the pool's topic, both in one script so a retry never sees the state stored without its delta. Call it
 * after the transaction that produced the fields has committed, so a client never sees a value the database may still
 * roll back. Returns whether the fields were stored.
 */
export async function publishPoolDelta(
  port: LivePort,
  env: InvictusEnv,
  pool: string,
  payload: PoolTopicPayload,
): Promise<boolean> {
  const call = publishPoolDeltaCall(env, pool, payload);
  return (await port.run(call.script, call.keys, call.args)) === 1;
}

/**
 * `publishPoolDelta` for many pools in one round trip, for each pool whether its fields were stored, in input order.
 * Each script is atomic alone and a repeat stores nothing new, so a failed pipeline is safe to send again. The caller
 * bounds the batch. O(pools), one trip.
 */
export async function publishPoolDeltas(
  port: LivePort,
  env: InvictusEnv,
  deltas: readonly Readonly<{ pool: string; payload: PoolTopicPayload }>[],
): Promise<boolean[]> {
  const answers = await port.pipeline(deltas.map(({ pool, payload }) => publishPoolDeltaCall(env, pool, payload)));
  return answers.map((written) => written === 1);
}

/** How much a pool's swap stream keeps: its length and how long an idle one lives. */
export type SwapStreamBounds = Readonly<{ length: number; ttlSeconds: number }>;

/**
 * Appends a pool's swaps (oldest first) to its stream and publishes the ones that were new, in one script. Call it after
 * the transaction that stored them has committed. A swap whose id the stream already holds is not published again, so a
 * redelivery shows nowhere twice, unless `republish` is set: a recovery of a publish that failed sends the swaps the
 * stream already holds too, which a watcher drops by their id. At most the newest `SWAP_LIMIT` go out per call, the most
 * a client shows. Returns how many were published.
 */
export async function publishSwaps(
  port: LivePort,
  env: InvictusEnv,
  pool: string,
  swaps: readonly LiveSwap[],
  bounds: SwapStreamBounds,
  republish = false,
): Promise<number> {
  if (
    !Number.isSafeInteger(bounds.length) ||
    bounds.length < SWAP_LIMIT ||
    !Number.isSafeInteger(bounds.ttlSeconds) ||
    bounds.ttlSeconds < 1
  )
    throw new RangeError('the stream holds at least a client page and lives at least a second');
  if (swaps.length === 0) return 0;
  const pairs = swaps.slice(-SWAP_LIMIT).flatMap((swap) => [swap.id, JSON.stringify(swap)]);
  return (await port.run(
    SWAPS_ADD,
    [swapStreamKey(env, pool)],
    [
      topicChannel(env, `pool/${pool}`),
      String(bounds.length),
      String(bounds.ttlSeconds),
      republish ? '1' : '0',
      ...pairs,
    ],
  )) as number;
}

/**
 * Drops the swaps of blocks above `block` from a pool's stream, which a reorg orphaned, and publishes a reset so the
 * topic's watchers read it again. The swaps of earlier blocks stay, and the replacement ones can be published under
 * their ids. Returns how many were dropped.
 */
export async function rollbackSwaps(
  port: LivePort,
  env: InvictusEnv,
  pool: string,
  block: number,
  bounds: SwapStreamBounds,
): Promise<number> {
  const call = rollbackSwapsCall(env, pool, block, bounds);
  return (await port.run(call.script, call.keys, call.args)) as number;
}

/** The call `rollbackSwaps` makes, for a pipeline that rolls many pools back in one round trip. */
export const rollbackSwapsCall = (
  env: InvictusEnv,
  pool: string,
  block: number,
  bounds: SwapStreamBounds,
): Extract<LiveCall, { script: string }> => ({
  script: SWAPS_ROLLBACK,
  keys: [swapStreamKey(env, pool)],
  args: [topicChannel(env, `pool/${pool}`), `${block + 1}-0`, String(bounds.ttlSeconds)],
});

/**
 * Stores a pool's candle at one interval under the revision of the last swap that moved it and, only if that is newer
 * than what was held, publishes it. Call it after the commit. Returns whether it was stored.
 */
export async function publishCandle(
  port: LivePort,
  env: InvictusEnv,
  pool: string,
  rev: bigint,
  candle: CandleRow,
): Promise<boolean> {
  const message = JSON.stringify({ writer: 'candle', rev: rev.toString(), candle });
  const written = await port.run(
    SET_IF_NEWER,
    [candleKey(env, pool, candle.interval)],
    [topicChannel(env, `pool/${pool}`), message, 'rev', padRevision(rev), 'json', JSON.stringify(candle)],
  );
  return written === 1;
}
