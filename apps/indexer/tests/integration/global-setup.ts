import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

const COMPOSE = new URL('../../../../infra/compose/compose-base.yaml', import.meta.url);
const ROLES = fileURLToPath(new URL('../../../../packages/db/bootstrap/roles.sql', import.meta.url));
const SHARED_MEMORY = 256 * 1024 * 1024;

// The image is the one the `postgres` service of infra/compose/compose-base.yaml runs, read from that file so the tests and the
// local stack never drift.
function composeImage(): string {
  const service = /^ {2}postgres:\n((?: {4}.*\n|\n)+)/m.exec(readFileSync(COMPOSE, 'utf8'));
  const image = service?.[1]?.match(/^ {4}image:\s*(\S+)\s*$/m)?.[1];
  if (!image) throw new Error('infra/compose/compose-base.yaml: the postgres service has no image');
  return image;
}

// The Redis image is the one the Redis services of infra/compose/compose-base.yaml run.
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
  const container = await new PostgreSqlContainer(composeImage())
    .withDatabase('invictus_test')
    .withUsername('postgres')
    .withSharedMemorySize(SHARED_MEMORY)
    // Tests write every row themselves; TimescaleDB's own jobs (retention, compression) would drop or lock their rows.
    .withCommand(['postgres', '-c', 'timescaledb.max_background_workers=0'])
    .withCopyFilesToContainer([{ source: ROLES, target: '/docker-entrypoint-initdb.d/100_roles.sql' }])
    .start();
  const redis = await new RedisContainer(redisImage()).start();
  project.provide('databaseUrl', container.getConnectionUri());
  project.provide('redisUrl', redis.getConnectionUrl());
  return async () => {
    await reportDeadlocks(container.getId());
    await Promise.all([container.stop(), redis.stop()]);
  };
}
