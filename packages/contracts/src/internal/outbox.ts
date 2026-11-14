// Outbox events: what the indexer commits beside its rows and the worker dispatches as jobs (etl.md §3.1). An event
// carries keys, never state: the consumer reads the current state, so a late event cannot write old data.
import { createHash } from 'node:crypto';
import { createPoolIdentity } from '@invictus/core';
import { z } from 'zod';
import { caip2, count, walletRef } from '../common.ts';

const blockRef = /* @__PURE__ */ z.strictObject({
  number: count,
  /** Absent where the event was found by reading accounts at a slot (Solana), which names no block hash. */
  hash: z.string().min(1).max(128).optional(),
});
/** A pool by its five parts, with no key beyond them at any depth; the public `poolIdentitySchema` is not strict. */
export const strictPoolIdentity = /* @__PURE__ */ z
  .strictObject({
    chain: caip2,
    protocol: z.string().min(1).max(32),
    variant: z.string().min(1).max(32),
    deployment: z.string().min(1).max(64),
    poolKey: z.strictObject({
      kind: z.enum(['address', 'id', 'account']),
      value: z.string().min(1).max(96),
    }),
  })
  .refine(
    (input) => {
      try {
        createPoolIdentity(input as Parameters<typeof createPoolIdentity>[0]);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'not a pool identity' },
  );

const tokenKey = /* @__PURE__ */ z.string().min(1).max(64);

export const poolDiscovered = /* @__PURE__ */ z
  .strictObject({
    type: z.literal('pool.discovered'),
    v: z.literal(1),
    chain: caip2,
    pool: strictPoolIdentity,
    block: blockRef,
    tokens: z.tuple([tokenKey, tokenKey]),
  })
  .refine((event) => event.chain === event.pool.chain, { message: 'the pool is on another chain', path: ['pool'] });
export const tokenDiscovered = /* @__PURE__ */ z.strictObject({
  type: z.literal('token.discovered'),
  v: z.literal(1),
  chain: caip2,
  token: tokenKey,
  block: blockRef,
});
export const walletAdded = /* @__PURE__ */ z.strictObject({
  type: z.literal('wallet.added'),
  v: z.literal(1),
  wallet: walletRef,
});

/** A consumer refuses a `type` or `v` it does not know; there is no coercion between versions. */
export const outboxEvent = /* @__PURE__ */ z.discriminatedUnion('type', [poolDiscovered, tokenDiscovered, walletAdded]);
export type OutboxEvent = z.infer<typeof outboxEvent>;

/** The natural key of a subject, as an ordered list: it does not depend on the order of an object's keys. */
export const poolKeyParts = (pool: z.infer<typeof strictPoolIdentity>): string[] => [
  pool.chain,
  pool.protocol,
  pool.variant,
  pool.deployment,
  pool.poolKey.kind,
  pool.poolKey.value,
];

const naturalKey = (event: OutboxEvent): string[] => {
  switch (event.type) {
    case 'pool.discovered':
      return poolKeyParts(event.pool);
    case 'token.discovered':
      return [event.chain, event.token];
    case 'wallet.added':
      return [event.wallet];
  }
};

/** sha256 of type, version and natural key: the same event enqueues one job, whoever dispatches it, however often. */
export const jobIdOf = (event: OutboxEvent): string =>
  createHash('sha256')
    .update(JSON.stringify([event.type, event.v, ...naturalKey(event)]))
    .digest('hex');
