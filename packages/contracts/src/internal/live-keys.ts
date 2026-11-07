// Redis keys and pub/sub channels, each prefixed by the environment (etl.md §3.3). The env is a parameter: contracts
// never read the process environment. Writes go through Lua that drops a write with a lower revision.
import { z } from 'zod';
import { count, decimal, measured, signedUnits, unixSeconds } from '../common.ts';
import { type CANDLE_INTERVALS, SWAP_LIMIT } from '../public/pool-detail.ts';
import { candleRow } from './candles.ts';
import type { ProviderId } from './observations.ts';

export const INVICTUS_ENVS = ['local', 'staging', 'production'] as const;
export const invictusEnv = /* @__PURE__ */ z.enum(INVICTUS_ENVS);
export type InvictusEnv = z.infer<typeof invictusEnv>;

export type AttentionLevel = 'hot' | 'warm' | 'cooling';

export const poolKey = (env: InvictusEnv, poolId: string) => `${env}:pool:${poolId}`;
export const watermarkKey = (env: InvictusEnv, chain: string) => `${env}:wm:${chain}`;
export const tokenPriceKey = (env: InvictusEnv, tokenId: string) => `${env}:token:${tokenId}:price`;
export const dueKey = (env: InvictusEnv, chain: string) => `${env}:due:${chain}`;
export const dueFailKey = (env: InvictusEnv, chain: string) => `${env}:due:fail:${chain}`;
/** The first page of a Discover list, kept warm by the worker: JSON `{ stamp, poolIds }` in the sort's descending order. */
export const discoverKey = (env: InvictusEnv, chain: string, tab: string, sort: string) =>
  `${env}:discover:${chain}:${tab}:${sort}`;
/** Set once the warm keys have been refilled from Postgres; a cache that lost its keys lost this too, which is how the worker knows. */
export const warmMarkerKey = (env: InvictusEnv) => `${env}:warm:marker`;
export const attentionKey = (env: InvictusEnv, level: AttentionLevel, chain: string) => `${env}:att:${level}:${chain}`;
/** The latest swaps of a pool, a stream capped at its length: the snapshot of a new watcher and the memory of what was published. */
export const swapStreamKey = (env: InvictusEnv, poolId: string) => `${env}:swaps:${poolId}`;
/** The latest candle of a pool at one interval, with the revision that wrote it. */
export const candleKey = (env: InvictusEnv, poolId: string, interval: (typeof CANDLE_INTERVALS)[number]) =>
  `${env}:candle:${poolId}:${interval}`;
export const budgetKey = (env: InvictusEnv, provider: ProviderId, day: string) => `${env}:budget:${provider}:${day}`;

/** A public delta channel; `topic` is for example `pool/<id>`. */
export const topicChannel = (env: InvictusEnv, topic: string) => `${env}:t:${topic}`;
/** A private topic; never published on a public channel. */
export const privateTopicChannel = (env: InvictusEnv, principal: string, topic: string) =>
  `${env}:u:${principal}:${topic}`;
/** The channel on which a revoked session's hash is published, so every api process closes that session's sockets. */
export const sessionRevokedChannel = (env: InvictusEnv) => `${env}:session:revoked`;
/** Set while a search has asked for a pool's stale figures, so a burst of searches asks once. */
export const searchMarkKey = (env: InvictusEnv, pool: string) => `${env}:attn:search:${pool}`;
/** The count of pools one user's searches asked for in the current minute. */
export const searchBudgetKey = (env: InvictusEnv, principal: string) => `${env}:attn:budget:${principal}`;
export const attentionChangedChannel = (env: InvictusEnv, chain: string) => `${env}:attn:changed:${chain}`;

/** A revision as the integer's decimal text: it is `height · 2³² + position`, past what a number holds exactly. */
export const revision = /* @__PURE__ */ z
  .string()
  .regex(/^\d{1,19}$/)
  .meta({
    description: 'A revision: a non-negative integer of at most 19 digits, as text.',
    examples: ['7516192768000'],
  });

/** The fields a topic carries, as text so a value is exact. */
const fields = /* @__PURE__ */ z.record(z.string().min(1).max(40), z.string().max(200));

/**
 * A swap as the indexer publishes it: the pool's balance change in base units, not yet oriented or priced. Its id is
 * `<block>-<log index>`, which is also its stream entry id, so a redelivery is refused where it is stored.
 */
export const liveSwap = /* @__PURE__ */ z.strictObject({
  id: z.string().regex(/^\d{1,16}-\d{1,10}$/),
  time: unixSeconds,
  amount0: signedUnits,
  amount1: signedUnits,
  txHash: z.string().regex(/^0x[0-9a-f]{64}$/),
  sender: z
    .string()
    .regex(/^0x[0-9a-f]{40}$/)
    .nullable(),
});
export type LiveSwap = z.infer<typeof liveSwap>;

const eventPayload = /* @__PURE__ */ z.strictObject({ writer: z.literal('event'), rev: revision, fields });
const readPayload = /* @__PURE__ */ z.strictObject({ writer: z.literal('read'), readRev: revision, fields });

/**
 * A pool topic delta of the hash fields. The indexer writes `event` fields under `rev`, the worker `read` fields under
 * `readRev`: two writers, two revisions.
 */
export const poolTopicPayload = /* @__PURE__ */ z.discriminatedUnion('writer', [eventPayload, readPayload]);
export type PoolTopicPayload = z.infer<typeof poolTopicPayload>;

/** Everything a pool's topic channel carries: the field deltas, the swaps new to its stream and its candle. */
export const poolTopicMessage = /* @__PURE__ */ z.discriminatedUnion('writer', [
  eventPayload,
  readPayload,
  /** The swaps new to the pool's stream, newest first. */
  z.strictObject({ writer: z.literal('swaps'), swaps: z.array(liveSwap).min(1).max(SWAP_LIMIT) }),
  /** The candle of a bucket after the swaps that moved it, under the revision of the last of them. */
  z.strictObject({ writer: z.literal('candle'), rev: revision, candle: candleRow }),
  /** A reorg dropped swaps and candles: the watchers read the pool's state again. */
  z.strictObject({ writer: z.literal('reset') }),
]);
export type PoolTopicMessage = z.infer<typeof poolTopicMessage>;

export const tokenPriceTopicPayload = /* @__PURE__ */ z.strictObject({
  rev: count,
  price: measured(decimal),
});
