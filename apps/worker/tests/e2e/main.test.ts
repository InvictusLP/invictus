import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { insertOutbox } from '@invictus/db';
import { Redis } from 'ioredis';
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
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const healthPort = (probe.address() as { port: number }).port;
    await new Promise((resolve) => probe.close(resolve));
    child = start({
      WORKER_ROLES: 'outbox-dispatch',
      DATABASE_URL: stack.url,
      QUEUE_REDIS_URL: inject('redisUrl'),
      HEALTH_HOST: '127.0.0.1',
      HEALTH_PORT: String(healthPort),
    });
    await insertOutbox(stack.as('indexer'), [row(events.token(1))]);
    await until(async () => {
      const { rows } = await sql<{
        done: boolean;
      }>`SELECT bool_and(dispatched_at IS NOT NULL) AS done FROM system.outbox`.execute(stack.owner);
      return rows[0]?.done;
    });
    // Alive, and ready once the schedules are set and its stores answer.
    const status = (path: string) =>
      new Promise<number | undefined>((resolve, reject) =>
        get({ host: '127.0.0.1', port: healthPort, path }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject),
      );
    expect(await status('/livez')).toBe(200);
    expect(await status('/readyz')).toBe(200);
    // The child writes to the database of the URL it was given (0), not to the stack's own (1 to 8).
    const childRedis = new Redis(inject('redisUrl'));
    try {
      expect(await childRedis.keys('local:queue:enrich:*')).not.toHaveLength(0);
      expect(await childRedis.get('local:queue:epoch')).not.toBeNull();
    } finally {
      childRedis.disconnect();
    }
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    expect((await exited)[0]).toBe(0);
  });
});
