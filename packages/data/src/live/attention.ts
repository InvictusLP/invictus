import { type AttentionLevel, attentionKey, type InvictusEnv } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';

const LEVELS: readonly AttentionLevel[] = ['hot', 'warm', 'cooling'];

/** A heartbeat: the pool holds `level` on `chain` until `expiresAt` (Unix ms); a late, earlier heartbeat never shortens it. */
export const heartbeat = (
  port: LivePort,
  env: InvictusEnv,
  level: AttentionLevel,
  chain: string,
  pool: string,
  expiresAt: number,
) => {
  if (!Number.isSafeInteger(expiresAt)) throw new RangeError('an expiry is whole milliseconds');
  return port.command(['ZADD', attentionKey(env, level, chain), 'GT', String(expiresAt), pool]);
};

/** Whether the pool holds `level` at `now`: its expiry is in the future. */
export async function holds(
  port: LivePort,
  env: InvictusEnv,
  level: AttentionLevel,
  chain: string,
  pool: string,
  now: number,
): Promise<boolean> {
  const score = await port.command(['ZSCORE', attentionKey(env, level, chain), pool]);
  return typeof score === 'string' && Number.parseInt(score, 10) > now;
}

/** Drops the expired members of every level of a chain, which bounds memory to the live ones. */
export async function trim(port: LivePort, env: InvictusEnv, chain: string, now: number): Promise<void> {
  for (const level of LEVELS)
    await port.command(['ZREMRANGEBYSCORE', attentionKey(env, level, chain), '-inf', String(now)]);
}

/** Up to `limit` pools holding `level` at `now`, from the `offset`th by expiry, so a caller can walk a long level in pages. */
export async function attended(
  port: LivePort,
  env: InvictusEnv,
  level: AttentionLevel,
  chain: string,
  now: number,
  offset: number,
  limit: number,
): Promise<string[]> {
  const pools = await port.command([
    'ZRANGEBYSCORE',
    attentionKey(env, level, chain),
    `(${now}`,
    '+inf',
    'LIMIT',
    String(offset),
    String(limit),
  ]);
  return Array.isArray(pools) ? pools.map(String) : [];
}
