// Redis keys and pub/sub channels, each prefixed by the environment (etl.md §3.3). The env is a parameter: contracts
// never read the process environment. Writes go through Lua that drops a write with a lower revision.
import { z } from 'zod';
import { count, decimal, measured } from '../common.ts';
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
 * A pool topic delta. The indexer writes `event` fields under `rev`, the worker `read` fields under `readRev`: two
 * writers, two revisions.
 */
export const poolTopicPayload = /* @__PURE__ */ z.discriminatedUnion('writer', [
  z.strictObject({ writer: z.literal('event'), rev: revision, fields }),
  z.strictObject({ writer: z.literal('read'), readRev: revision, fields }),
]);
export type PoolTopicPayload = z.infer<typeof poolTopicPayload>;

export const tokenPriceTopicPayload = /* @__PURE__ */ z.strictObject({
  rev: count,
  price: measured(decimal),
});
