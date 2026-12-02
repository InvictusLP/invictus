import { readFileSync } from 'node:fs';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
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

// One Redis for the whole run; each test works in keys of its own.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new RedisContainer(composeImage()).start();
  project.provide('redisUrl', container.getConnectionUrl());
  return async () => {
    await container.stop();
  };
}
