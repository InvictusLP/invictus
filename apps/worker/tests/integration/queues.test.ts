import { JOBS } from '@invictus/contracts/internal';
import { Queue, UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkerRole } from '../../src/env.ts';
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
    expect(parked.data).toMatchObject({ reason: 'boom', attempts: 1 });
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

  it('refuses a role without a handler', () => {
    expect(() => stack.queues().start(['refresh'], {})).toThrow('worker role refresh has no handler');
  });
});
