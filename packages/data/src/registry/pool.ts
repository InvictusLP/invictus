import type { PoolIdentity, TokenIdentity } from '@invictus/core';

/** A creation event as decoded: the chain it happened on and the contract that emitted it. */
export type CreationEvent = Readonly<{ chain: string; emitter: string }>;

export type Registration =
  | Readonly<{ ok: true; pool: PoolIdentity; tokens: readonly [TokenIdentity, TokenIdentity] }>
  | Readonly<{ ok: false; reason: 'unknown_emitter' | 'chain_mismatch' | 'identical_tokens' | 'token_is_pool' }>;

/**
 * A pool is registered only from a creation event emitted by a known deployment (a lookalike contract emitting a real
 * signature is refused). Equal tokens and a token equal to the pool are refused. O(1).
 */
export function registerPool(input: {
  pool: PoolIdentity;
  event: CreationEvent;
  tokens: readonly [TokenIdentity, TokenIdentity];
  isDeployment: (chain: string, emitter: string) => boolean;
}): Registration {
  const { pool, event, tokens, isDeployment } = input;
  if (!isDeployment(event.chain, event.emitter)) return { ok: false, reason: 'unknown_emitter' };
  if (event.chain !== pool.chain || tokens.some((token) => token.chain !== pool.chain))
    return { ok: false, reason: 'chain_mismatch' };
  const [left, right] = tokens;
  if (left.kind === right.kind && left.value.toLowerCase() === right.value.toLowerCase())
    return { ok: false, reason: 'identical_tokens' };
  if (tokens.some((token) => token.value.toLowerCase() === pool.poolKey.value.toLowerCase()))
    return { ok: false, reason: 'token_is_pool' };
  return { ok: true, pool, tokens };
}
