import type { LivePort } from '@invictus/data';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { holdLease } from '../../src/lease.ts';
import { createAntiEntropy } from '../../src/loops/anti-entropy/job.ts';
import type { Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const lease = settingDefaults['worker.lease'];
const settings = settingDefaults['worker.anti_entropy'];

describe('anti-entropy job', () => {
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

  const setup = () => {
    const schedule = vi.fn();
    const onReport = vi.fn();
    const job = createAntiEntropy({
      db: stack.as('worker'),
      live,
      env: 'local',
      queues: { schedule } as unknown as Queues,
      reads: new Map([['eip155:1', { head: vi.fn(), at: vi.fn() }]]),
      settings: () => settings,
      lease: () => lease,
      holder: 'me',
      now: () => 10_000,
      onReport,
      onError: (error) => stack.errors.push(error),
    });
    return { job, schedule, onReport };
  };
  const run = (job: ReturnType<typeof setup>['job'], level: 'hot' | 'warm') =>
    job.handler({ level, tick: 0 }, { signal: new AbortController().signal, attempt: 1 });

  it('verifies a level on each chain under its lease, and leaves hot to the refresh loop', async () => {
    const { job, onReport } = setup();
    await run(job, 'hot');
    expect(onReport).not.toHaveBeenCalled();
    await run(job, 'warm');
    expect(onReport).toHaveBeenCalledWith('eip155:1', 'warm', {
      taken: 0,
      protocols: {},
      unreadable: 0,
      skipped: false,
    });
    const next = await holdLease(
      stack.as('worker'),
      { kind: 'anti-entropy', scope: 'warm:eip155:1', holder: 'next' },
      lease,
      vi.fn(),
    );
    expect(next).toBeDefined();
    await next?.release();
  });

  it('does nothing for a level while another process holds it', async () => {
    const held = await holdLease(
      stack.as('worker'),
      { kind: 'anti-entropy', scope: 'warm:eip155:1', holder: 'other' },
      lease,
      vi.fn(),
    );
    const { job, onReport } = setup();
    await run(job, 'warm');
    expect(onReport).not.toHaveBeenCalled();
    await held?.release();
  });

  it('schedules the warm and cooling cadences', async () => {
    const { job, schedule } = setup();
    await job.schedule();
    expect(schedule.mock.calls).toEqual([
      ['anti-entropy', { level: 'warm', tick: 0 }, settings.warm_ms],
      ['anti-entropy', { level: 'cooling', tick: 0 }, settings.cooling_ms],
    ]);
  });
});
