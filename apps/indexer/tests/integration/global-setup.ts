import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

const COMPOSE = new URL('../../../../compose.yaml', import.meta.url);
const ROLES = fileURLToPath(new URL('../../../../packages/db/bootstrap/roles.sql', import.meta.url));
const SHARED_MEMORY = 256 * 1024 * 1024;

// The image is the one the `postgres` service of compose.yaml runs, read from that file so the tests and the local
// stack never drift.
function composeImage(): string {
  const service = /^ {2}postgres:\n((?: {4}.*\n|\n)+)/m.exec(readFileSync(COMPOSE, 'utf8'));
  const image = service?.[1]?.match(/^ {4}image:\s*(\S+)\s*$/m)?.[1];
  if (!image) throw new Error('compose.yaml: the postgres service has no image');
  return image;
}

// The Redis image is the one the Redis services of compose.yaml run.
function redisImage(): string {
  const image = /^\s+image:\s*&redis\s+(\S+)\s*$/m.exec(readFileSync(COMPOSE, 'utf8'))?.[1];
  if (!image) throw new Error('compose.yaml: no Redis image');
  return image;
}

// One Postgres and one Redis for the whole run. The roles come from the file compose mounts, applied at init as in compose. Tests
// create their own databases inside it and never touch this one's data.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer(composeImage())
    .withDatabase('invictus_test')
    .withUsername('postgres')
    .withSharedMemorySize(SHARED_MEMORY)
    .withCopyFilesToContainer([{ source: ROLES, target: '/docker-entrypoint-initdb.d/100_roles.sql' }])
    .start();
  const redis = await new RedisContainer(redisImage()).start();
  project.provide('databaseUrl', container.getConnectionUri());
  project.provide('redisUrl', redis.getConnectionUrl());
  return async () => {
    await Promise.all([container.stop(), redis.stop()]);
  };
}
