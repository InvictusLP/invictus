import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sessionHashOf } from '../http/gate.ts';
import type { Db } from './db.ts';
import { endRefusedSessions } from './refused.ts';
import { markSeen, revokeCached } from './sessions.ts';

export type TouchOptions = {
  readonly redis: Redis;
  readonly env: string;
  readonly db: Db;
  readonly now: () => number;
  /** How long an ended session's tombstone outlives it. */
  readonly tombstoneMs: () => number;
};

/**
 * The gate marks a session as touched at most once a minute. After the answer is sent, the touch is written to the
 * cache (so the idle limit counts from now) and to the row; a failure is logged, never shown to the caller. The same
 * transaction asks whether the account is still allowed a session (suspended, closed or sanctioned accounts are not)
 * and, if not, commits the ended sessions before tombstoning them, so a refused account is cut off within a minute of its last use.
 */
export function registerTouch(app: FastifyInstance, { redis, env, db, now, tombstoneMs }: TouchOptions): void {
  app.addHook('onResponse', async (request) => {
    const { caller } = request;
    if (caller?.kind !== 'session' || !caller.touch) return;
    const hash = sessionHashOf(request);
    if (!hash) return;
    try {
      await markSeen(redis, env, hash, now());
      const ended = await db(caller.principal, async (client) => {
        await client.query("UPDATE users.sessions SET last_active_at = now() WHERE token_hash = decode($1, 'hex')", [
          hash,
        ]);
        return endRefusedSessions(client, caller.principal, tombstoneMs());
      });
      if (ended) await revokeCached(redis, env, ended, tombstoneMs());
    } catch (error) {
      request.log.error({ err: error }, 'session touch failed');
      try {
        await redis.del(`${env}:touch:${hash}`);
      } catch (resetError) {
        request.log.error({ err: resetError }, 'session touch reset failed');
      }
    }
  });
}
