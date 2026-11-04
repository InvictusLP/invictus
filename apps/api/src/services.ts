import type { SettingsRow } from '@invictus/config';
import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import type { Env } from './env.ts';

/** What the request pipeline and the handlers reach; `main.ts` builds it once and passes it down, with no singleton. */
export type Services = {
  readonly pool: pg.Pool;
  readonly redis: Redis;
  /** True while both stores answer. */
  readonly ping: () => Promise<boolean>;
  readonly readSettings: () => Promise<readonly SettingsRow[]>;
  readonly close: () => Promise<void>;
};

export function createServices(env: Env, log: FastifyBaseLogger): Services {
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10, statement_timeout: 2000 });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  // Without a listener a lost idle connection (a store restart) is an uncaught exception that ends the process, and
  // ioredis would print to the console past the redacting logger.
  pool.on('error', (error) => log.error({ err: error }, 'postgres pool error'));
  redis.on('error', (error) => log.error({ err: error }, 'redis error'));
  return {
    pool,
    redis,
    ping: async () => {
      try {
        await Promise.all([pool.query('select 1'), redis.ping()]);
        return true;
      } catch {
        return false;
      }
    },
    readSettings: async () => (await pool.query<SettingsRow>('select key, value from system.settings')).rows,
    close: async () => {
      await Promise.all([pool.end(), redis.quit()]);
    },
  };
}
