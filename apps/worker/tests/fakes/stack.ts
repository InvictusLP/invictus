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

/** A database of its own (migrated, connected as the worker role) and a Redis key prefix of its own. */
export async function openStack(): Promise<Stack> {
  const database = await createTestDatabase(inject('databaseUrl'));
  const redis = new Redis(inject('redisUrl'));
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
        url: inject('redisUrl'),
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
