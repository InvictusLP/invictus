import { readFileSync } from 'node:fs';
import { startPostgres } from '@invictus/db/tests';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    redisUrl: string;
    databaseUrl: string;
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

// One Redis and one Postgres for the whole run; each test works in keys or a database of its own.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [container, postgres] = await Promise.all([new RedisContainer(composeImage()).start(), startPostgres()]);
  project.provide('redisUrl', container.getConnectionUrl());
  project.provide('databaseUrl', postgres.url);
  return async () => {
    await Promise.all([container.stop(), postgres.stop()]);
  };
}
