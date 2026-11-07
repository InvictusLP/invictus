import { JOBS } from '@invictus/contracts/internal';
import { Queue, UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkerRole } from '../../src/env.ts';
import { DeferJob } from '../../src/queues.ts';
import { openStack, type Stack } from '../fakes/stack.ts';
import { until } from '../fakes/wait.ts';
import { samples } from '../fixtures/payloads.ts';

const kinds = Object.keys(JOBS) as WorkerRole[];

describe('queues', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  it.each(kinds)('%s: the same payload twice is one job, run once', async (kind) => {
    const queues = stack.queues();
    const handler = vi.fn(async () => undefined);
    await queues.enqueue(kind, samples[kind] as never);
    await queues.enqueue(kind, samples[kind] as never);
    queues.start([kind], { [kind]: handler });
    await until(() => handler.mock.calls.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(samples[kind], expect.objectContaining({ attempt: 1 }));
  });

  it('adds jobs of several kinds together under the ids `enqueue` gives, and a repeat adds nothing', async () => {
    const queues = stack.queues({ prefix: `${stack.prefix}-many` });
    const jobs = [
      { kind: 'enrich', payload: samples.enrich },
      { kind: 'wallet-backfill', payload: samples['wallet-backfill'] },
    ] as const;
    await queues.enqueueMany(jobs);
    await queues.enqueueMany(jobs);
    await queues.enqueue('enrich', samples.enrich);
    const counts = await Promise.all(
      jobs.map(async ({ kind }) => {
        const q = new Queue(JOBS[kind].queue, { connection: stack.redis, prefix: `${stack.prefix}-many` });
        const count = await q.getJobCountByTypes('waiting');
        await q.close();
        return count;
      }),
    );
    expect(counts).toEqual([1, 1]);
  });

  it('adds none of the jobs when one payload does not parse', async () => {
    const queues = stack.queues({ prefix: `${stack.prefix}-none` });
    await expect(
      queues.enqueueMany([
        { kind: 'enrich', payload: samples.enrich },
        { kind: 'refresh', payload: { chain: 'eip155:8453' } as never },
      ]),
    ).rejects.toThrow();
    const q = new Queue(JOBS.enrich.queue, { connection: stack.redis, prefix: `${stack.prefix}-none` });
    expect(await q.getJobCountByTypes('waiting')).toBe(0);
    await q.close();
  });

  it('refuses a payload that does not parse, before it reaches Redis', async () => {
    await expect(stack.queues().enqueue('refresh', { chain: 'eip155:8453' } as never)).rejects.toThrow();
  });

  it('parks a payload of an unknown version in the dead-letter queue with its reason, without running it', async () => {
    const queues = stack.queues();
    const handler = vi.fn(async () => undefined);
    const stale = { event: { ...samples.enrich.event, v: 2 } };
    // Bypass `enqueue`, which would refuse it: a producer of another version wrote this.
    const { Queue } = await import('bullmq');
    const raw = new Queue(JOBS.enrich.queue, { connection: stack.redis, prefix: stack.prefix });
    await raw.add('enrich', stale, { jobId: 'enrich.stale' });
    queues.start(['enrich'], { enrich: handler });
    const dead = new Queue(JOBS.enrich.deadLetter, { connection: stack.redis, prefix: stack.prefix });
    const parked = await until(async () => (await dead.getJobs(['waiting']))[0]);
    expect(parked.data).toMatchObject({ jobId: 'enrich.stale', payload: stale });
    expect(parked.data.reason).toMatch(/^invalid payload: event\.v: /);
    expect(handler).not.toHaveBeenCalled();
    await Promise.all([raw.close(), dead.close()]);
  });

  it('parks a job whose attempts are spent, once', async () => {
    // Its own prefix: the job above, kept after it completed, would make this enqueue a duplicate.
    const prefix = `${stack.prefix}-spent`;
    const queues = stack.queues({ prefix });
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });
    await queues.enqueue('outbox-dispatch', {});
    queues.start(['outbox-dispatch'], { 'outbox-dispatch': handler });
    const { Queue } = await import('bullmq');
    const dead = new Queue(JOBS['outbox-dispatch'].deadLetter, { connection: stack.redis, prefix });
    const parked = await until(async () => (await dead.getJobs(['waiting']))[0]);
    expect(parked.data).toMatchObject({ reason: 'boom' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(await dead.getJobs(['waiting'])).toHaveLength(1);
    await dead.close();
  });

  it('parks a job whose handler says it can never succeed, with attempts left', async () => {
    const prefix = `${stack.prefix}-unrecoverable`;
    const queues = stack.queues({ prefix });
    await queues.enqueue('enrich', samples.enrich);
    queues.start(['enrich'], {
      enrich: async () => {
        throw new UnrecoverableError('unsupported chain');
      },
    });
    const dead = new Queue(JOBS.enrich.deadLetter, { connection: stack.redis, prefix });
    const parked = await until(async () => (await dead.getJobs(['waiting']))[0]);
    expect(parked.data.reason).toBe('unsupported chain');
    await dead.close();
  });

  it('runs a deferred job again after its delay, without spending an attempt', async () => {
    const prefix = `${stack.prefix}-deferred`;
    const queues = stack.queues({ prefix });
    const attempts = JOBS.enrich.attempts;
    const handler = vi.fn(async () => {
      // More deferrals than the job has attempts.
      if (handler.mock.calls.length <= attempts + 1) throw new DeferJob(20, 'not yet');
    });
    await queues.enqueue('enrich', samples.enrich);
    queues.start(['enrich'], { enrich: handler });
    await until(() => handler.mock.calls.length === attempts + 2);
    const dead = new Queue(JOBS.enrich.deadLetter, { connection: stack.redis, prefix });
    expect(await dead.getJobs(['waiting'])).toHaveLength(0);
    await dead.close();
  });

  it('refuses a role without a handler', () => {
    expect(() => stack.queues().start(['refresh'], {})).toThrow('worker role refresh has no handler');
  });
});
