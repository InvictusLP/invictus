import { randomUUID } from 'node:crypto';
import type { LivePort } from '@invictus/data';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { holdLease } from '../../src/lease.ts';
import { createRefresh } from '../../src/loops/refresh/job.ts';
import type { Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const lease = settingDefaults['worker.lease'];
const refreshSettings = settingDefaults['worker.refresh'];

describe('refresh job', () => {
  let stack: Stack;
  let live: LivePort;
  beforeAll(async () => {
    stack = await openStack();
    live = {
      run: (script, keys, args) => stack.redis.eval(script, keys.length, ...keys, ...args),
      command: (words) => stack.redis.call(words[0] as string, ...(words.slice(1) as string[])),
    };
  }, 120_000);
  afterAll(() => stack.close());

  const setup = (chain: string, holder = 'me') => {
    const schedule = vi.fn();
    const onReport = vi.fn();
    const read = vi.fn();
    const job = createRefresh({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule } as unknown as Queues,
      readers: new Map([[chain, read]]),
      settings: () => refreshSettings,
      lease: () => lease,
      holder,
      now: () => 10_000,
      onReport,
      onError: (error) => stack.errors.push(error),
    });
    return { job, schedule, onReport, read };
  };
  const run = (job: ReturnType<typeof setup>['job'], chain: string) =>
    job.handler({ chain, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });

  it('runs a pass under the chain lease and frees the lease after it', async () => {
    const chain = `eip155:${randomUUID()}`;
    const { job, onReport } = setup(chain);
    await run(job, chain);
    expect(onReport).toHaveBeenCalledWith(chain, { taken: 0, published: 0, overdue: 0, failed: 0, gaveUp: 0 });
    const next = await holdLease(stack.as('worker'), { kind: 'refresh', scope: chain, holder: 'next' }, lease, vi.fn());
    expect(next).toBeDefined();
    await next?.release();
  });

  it('does nothing while another process holds the chain lease, or for a chain it does not read', async () => {
    const chain = `eip155:${randomUUID()}`;
    const held = await holdLease(
      stack.as('worker'),
      { kind: 'refresh', scope: chain, holder: 'other' },
      lease,
      vi.fn(),
    );
    const { job, onReport } = setup(chain);
    await run(job, chain);
    await run(job, 'eip155:other');
    expect(onReport).not.toHaveBeenCalled();
    await held?.release();
  });

  it('schedules one tick per chain it reads', async () => {
    const { job, schedule } = setup('eip155:1');
    await job.schedule();
    expect(schedule).toHaveBeenCalledExactlyOnceWith(
      'refresh',
      { chain: 'eip155:1', tick: 0 },
      refreshSettings.tick_ms,
    );
  });
});
