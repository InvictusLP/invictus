import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sessionHashOf } from '../http/gate.ts';
import type { Db } from './db.ts';
import { markSeen } from './sessions.ts';

export type TouchOptions = {
  readonly redis: Redis;
  readonly env: string;
  readonly db: Db;
  readonly now: () => number;
};

/**
 * The gate marks a session as touched at most once a minute. After the answer is sent, the touch is written to the
 * cache (so the idle limit counts from now) and to the row; a failure is logged, never shown to the caller.
 */
export function registerTouch(app: FastifyInstance, { redis, env, db, now }: TouchOptions): void {
  app.addHook('onResponse', async (request) => {
    const { caller } = request;
    if (caller?.kind !== 'session' || !caller.touch) return;
    const hash = sessionHashOf(request.headers.cookie);
    if (!hash) return;
    try {
      await markSeen(redis, env, hash, now());
      await db(caller.principal, (client) =>
        client.query("UPDATE users.sessions SET last_active_at = now() WHERE token_hash = decode($1, 'hex')", [hash]),
      );
    } catch (error) {
      request.log.error({ err: error }, 'session touch failed');
    }
  });
}
