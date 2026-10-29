// Redis keys and pub/sub channels, each prefixed by the environment (etl.md §3.3). The env is a parameter: contracts
// never read the process environment. Writes go through Lua that drops a write with a lower revision.
import { z } from 'zod';
import { count, decimal, VALUE_STATES } from '../common.ts';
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
export const attentionKey = (env: InvictusEnv, level: AttentionLevel, chain: string) => `${env}:att:${level}:${chain}`;
export const budgetKey = (env: InvictusEnv, provider: ProviderId, day: string) => `${env}:budget:${provider}:${day}`;

/** A public delta channel; `topic` is for example `pool/<id>`. */
export const topicChannel = (env: InvictusEnv, topic: string) => `${env}:t:${topic}`;
/** A private topic; never published on a public channel (ADR-0158). */
export const privateTopicChannel = (env: InvictusEnv, principal: string, topic: string) =>
  `${env}:u:${principal}:${topic}`;
export const attentionChangedChannel = (env: InvictusEnv, chain: string) => `${env}:attn:changed:${chain}`;

/** The fields a topic carries, as text so a value is exact (ADR-0024). */
const fields = /* @__PURE__ */ z.record(z.string().min(1).max(40), z.string().max(200));

/**
 * A pool topic delta. The indexer writes `event` fields under `rev`, the worker `read` fields under `readRev`: two
 * writers, two revisions.
 */
export const poolTopicPayload = /* @__PURE__ */ z.discriminatedUnion('writer', [
  z.strictObject({ writer: z.literal('event'), rev: count, fields }),
  z.strictObject({ writer: z.literal('read'), readRev: count, fields }),
]);
export type PoolTopicPayload = z.infer<typeof poolTopicPayload>;

export const tokenPriceTopicPayload = /* @__PURE__ */ z.strictObject({
  rev: count,
  price: decimal,
  state: z.enum(VALUE_STATES),
  asOf: count,
});
