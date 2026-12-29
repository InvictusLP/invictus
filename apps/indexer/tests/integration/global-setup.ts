import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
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
function redisImage(): string {
  const image = /^\s+image:\s*(redis:\S+)\s*$/m.exec(readFileSync(COMPOSE, 'utf8'))?.[1];
  if (!image) throw new Error('infra/compose/compose-base.yaml: no Redis image');
  return image;
}

/**
 * A deadlock's error names its processes and relations but not their statements; Postgres logs those. When the run had
 * one, the statements go to the test output, so a flake leaves the evidence of what took the locks.
 */
async function reportDeadlocks(containerId: string): Promise<void> {
  try {
    const { stdout, stderr } = await promisify(execFile)('docker', ['logs', containerId], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const lines = `${stdout}\n${stderr}`.split('\n');
    lines.forEach((line, i) => {
      if (line.includes('deadlock detected'))
        process.stderr.write(`${lines.slice(Math.max(0, i - 1), i + 12).join('\n')}\n---\n`);
    });
  } catch {
    // Without the Docker CLI there is nothing to add to the test's own error.
  }
}

// One Postgres and one Redis for the whole run. The roles come from the file compose mounts, applied at init as in compose. Tests
// create their own databases inside it and never touch this one's data.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [postgres, redis] = await Promise.all([startPostgres(), new RedisContainer(redisImage()).start()]);
  project.provide('databaseUrl', postgres.url);
  project.provide('redisUrl', redis.getConnectionUrl());
  return async () => {
    await reportDeadlocks(postgres.id);
    await Promise.all([postgres.stop(), redis.stop()]);
  };
}
