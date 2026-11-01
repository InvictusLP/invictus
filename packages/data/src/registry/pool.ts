import type { PoolIdentity, TokenIdentity } from '@invictus/core';
import { foldValue } from './token.ts';

/** A creation event as decoded: the contract that emitted it and the pool and tokens it announces. */
export type CreationEvent = Readonly<{
  chain: string;
  emitter: string;
  pool: PoolIdentity;
  tokens: readonly [TokenIdentity, TokenIdentity];
}>;

export type Registration =
  | Readonly<{ ok: true; pool: PoolIdentity; tokens: readonly [TokenIdentity, TokenIdentity] }>
  | Readonly<{ ok: false; reason: 'unknown_emitter' | 'chain_mismatch' | 'identical_tokens' | 'token_is_pool' }>;

/**
 * A pool is registered only from a creation event emitted by a known deployment (a lookalike contract emitting a real
 * signature is refused), and what is registered is what the event announces. Equal tokens and a token equal to the pool
 * are refused. O(1).
 */
export function registerPool(
  event: CreationEvent,
  isDeployment: (chain: string, emitter: string) => boolean,
): Registration {
  const { pool, tokens } = event;
  if (!isDeployment(event.chain, event.emitter)) return { ok: false, reason: 'unknown_emitter' };
  if (event.chain !== pool.chain || tokens.some((token) => token.chain !== pool.chain))
    return { ok: false, reason: 'chain_mismatch' };
  const [left, right] = tokens;
  if (left.kind === right.kind && foldValue(left.chain, left.value) === foldValue(right.chain, right.value))
    return { ok: false, reason: 'identical_tokens' };
  if (tokens.some((token) => foldValue(token.chain, token.value) === foldValue(pool.chain, pool.poolKey.value)))
    return { ok: false, reason: 'token_is_pool' };
  return { ok: true, pool, tokens };
}
