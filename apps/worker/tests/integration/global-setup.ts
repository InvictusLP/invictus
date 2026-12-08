import { readFileSync } from 'node:fs';
import { startPostgres } from '@invictus/db/tests';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

const COMPOSE = new URL('../../../../infra/compose/compose-base.yaml', import.meta.url);

// The image is the one the Redis services of infra/compose/compose-base.yaml run, read from that file so the tests and the
// local stack never drift.
function composeImage(): string {
  const image = /^\s+image:\s*(redis:\S+)\s*$/m.exec(readFileSync(COMPOSE, 'utf8'))?.[1];
  if (!image) throw new Error('infra/compose/compose-base.yaml: no Redis image');
  return image;
}

// One Postgres and one Redis for the whole run; a test works in a database and a key prefix of its own.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [postgres, redis] = await Promise.allSettled([startPostgres(), new RedisContainer(composeImage()).start()]);
  if (postgres.status === 'rejected' || redis.status === 'rejected') {
    // One container may be up: stop it before the failure is reported.
    await Promise.all([
      postgres.status === 'fulfilled' ? postgres.value.stop() : undefined,
      redis.status === 'fulfilled' ? redis.value.stop() : undefined,
    ]);
    throw postgres.status === 'rejected' ? postgres.reason : (redis as PromiseRejectedResult).reason;
  }
  project.provide('databaseUrl', postgres.value.url);
  project.provide('redisUrl', redis.value.getConnectionUrl());
  return async () => {
    await Promise.all([postgres.value.stop(), redis.value.stop()]);
  };
}
