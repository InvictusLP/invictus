import { type InvictusEnv, sessionRevokedChannel } from '@invictus/contracts/internal';
import type { Redis } from 'ioredis';

const key = (env: string, hash: string) => `${env}:session:${hash}`;

/** Puts a session where the gate reads it; it ends by itself at the absolute limit. */
export async function cacheSession(
  redis: Redis,
  env: string,
  session: { hash: string; principal: string; nowMs: number; absoluteMs: number },
): Promise<void> {
  const at = String(session.nowMs);
  await redis
    .multi()
    .hset(key(env, session.hash), { principal: session.principal, created_ms: at, seen_ms: at })
    .pexpire(key(env, session.hash), session.absoluteMs)
    .exec();
}

/** Records that a session was used, so the idle limit counts from now. */
export const markSeen = (redis: Redis, env: string, hash: string, nowMs: number): Promise<number> =>
  redis.eval(
    "if redis.call('EXISTS', KEYS[1]) == 1 and redis.call('HEXISTS', KEYS[1], 'revoked') == 0 then return redis.call('HSET', KEYS[1], 'seen_ms', ARGV[1]) end return 0",
    1,
    key(env, hash),
    String(nowMs),
  ) as Promise<number>;

/**
 * Ends sessions for the gate: a tombstone that outlives the longest the session could have lived, so a stolen cookie
 * is refused (401), not treated as unknown. Every API process is told to close the session's sockets.
 */
export async function revokeCached(
  redis: Redis,
  env: string,
  hashes: readonly string[],
  tombstoneMs: number,
): Promise<void> {
  if (hashes.length === 0) return;
  const pipeline = redis.multi();
  for (const hash of hashes) {
    pipeline.hset(key(env, hash), 'revoked', '1').pexpire(key(env, hash), tombstoneMs);
    pipeline.publish(sessionRevokedChannel(env as InvictusEnv), hash);
  }
  const results = await pipeline.exec();
  if (!results) throw new Error('Session revocation transaction aborted');
  for (const [error] of results) {
    if (error) throw error;
  }
}
