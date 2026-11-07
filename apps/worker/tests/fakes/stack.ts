import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { createQueues, type QueueOptions, type Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';

export type Stack = TestDatabase & {
  /** A key prefix of this stack's own, so tests share one Redis without sharing keys. */
  prefix: string;
  redis: Redis;
  errors: unknown[];
  queues: (overrides?: Partial<QueueOptions>) => Queues;
  close: () => Promise<void>;
};

/**
 * The test files of a run share one Redis server, and a live key is named by environment and chain alone, so two files
 * running at once could read each other's pools. Each concurrent worker of the run gets a Redis database of its own
 * (1 to 8; the e2e children use 0 and `warm-up.test.ts` uses 9), emptied when a stack opens, so a file also never sees
 * what an earlier file of its worker left behind.
 */
const REDIS_DATABASES = 8;
const redisUrl = (): string =>
  `${inject('redisUrl').replace(/\/\d*$/, '')}/${1 + (Number(process.env.VITEST_POOL_ID ?? 1) % REDIS_DATABASES)}`;

/** A database of its own (migrated, connected as the worker role) and a Redis key prefix of its own. */
export async function openStack(): Promise<Stack> {
  const database = await createTestDatabase(inject('databaseUrl'));
  const redis = new Redis(redisUrl());
  await redis.flushdb();
  const prefix = `test-${randomUUID()}`;
  const errors: unknown[] = [];
  const made: Queues[] = [];
  return {
    ...database,
    prefix,
    redis,
    errors,
    queues: (overrides) => {
      const queues = createQueues({
        url: redisUrl(),
        prefix,
        retention: () => settingDefaults['worker.queue_retention'],
        onError: (error) => errors.push(error),
        ...overrides,
      });
      made.push(queues);
      return queues;
    },
    close: async () => {
      await Promise.all(made.map((queues) => queues.close()));
      redis.disconnect();
      await database.drop();
    },
  };
}
