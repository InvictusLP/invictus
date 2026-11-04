import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { insertOutbox } from '@invictus/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { openStack, type Stack } from '../fakes/stack.ts';
import { until } from '../fakes/wait.ts';
import { events, row } from '../fixtures/events.ts';

const main = fileURLToPath(new URL('../../src/main.ts', import.meta.url));

describe('the worker process', () => {
  let stack: Stack;
  let child: ChildProcess | undefined;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(async () => {
    child?.kill('SIGKILL');
    await stack.close();
  });

  const start = (env: Record<string, string>) =>
    spawn('node', [main], {
      env: { ...process.env, INVICTUS_ENV: 'local', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  it('stops at start with the variable names, not their values, when its configuration is wrong', async () => {
    const bad = start({
      WORKER_ROLES: 'nope',
      DATABASE_URL: 'postgres://user:secret@127.0.0.1/db',
      QUEUE_REDIS_URL: inject('redisUrl'),
    });
    let stderr = '';
    bad.stderr?.on('data', (chunk) => (stderr += chunk));
    const [code] = await once(bad, 'exit');
    expect(code).toBe(1);
    expect(stderr).toContain('WORKER_ROLES');
    expect(stderr).not.toContain('secret');
  });

  it('checks the queue epoch, schedules the dispatcher, dispatches a row written later and exits on SIGTERM', async () => {
    child = start({ WORKER_ROLES: 'outbox-dispatch', DATABASE_URL: stack.url, QUEUE_REDIS_URL: inject('redisUrl') });
    await insertOutbox(stack.as('indexer'), [row(events.token(1))]);
    await until(async () => {
      const { rows } = await sql<{
        done: boolean;
      }>`SELECT bool_and(dispatched_at IS NOT NULL) AS done FROM system.outbox`.execute(stack.owner);
      return rows[0]?.done;
    });
    expect(await stack.redis.keys('local:queue:enrich:*')).not.toHaveLength(0);
    expect(await stack.redis.get('local:queue:epoch')).not.toBeNull();
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    expect((await exited)[0]).toBe(0);
  });
});
