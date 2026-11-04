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

const COMPOSE = new URL('../../../../compose.yaml', import.meta.url);

// The image is the one the Redis services of compose.yaml run, read from that file so the tests and the local stack
// never drift.
function composeImage(): string {
  const image = /^\s+image:\s*&redis\s+(\S+)\s*$/m.exec(readFileSync(COMPOSE, 'utf8'))?.[1];
  if (!image) throw new Error('compose.yaml: no Redis image');
  return image;
}

// One Postgres and one Redis for the whole run; a test works in a database and a key prefix of its own.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [postgres, redis] = await Promise.all([startPostgres(), new RedisContainer(composeImage()).start()]);
  project.provide('databaseUrl', postgres.url);
  project.provide('redisUrl', redis.getConnectionUrl());
  return async () => {
    await Promise.all([postgres.stop(), redis.stop()]);
  };
}
