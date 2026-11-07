import { JOBS } from '@invictus/contracts/internal';
import { insertOutbox } from '@invictus/db';
import { Queue } from 'bullmq';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureEpoch } from '../../src/epoch.ts';
import { createOutbox } from '../../src/outbox/dispatcher.ts';
import type { Queues } from '../../src/queues.ts';
import { openStack, type Stack } from '../fakes/stack.ts';
import { sleep, until } from '../fakes/wait.ts';
import { events, row } from '../fixtures/events.ts';

const settings = () => ({ batch: 10, poll_ms: 50, rebuild_window_s: 3_600 });

describe('outbox dispatcher', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  const undispatched = async () =>
    Number(
      (
        await sql<{ n: string }>`SELECT count(*) AS n FROM system.outbox WHERE dispatched_at IS NULL`.execute(
          stack.owner,
        )
      ).rows[0]?.n,
    );
  const waiting = async (queue: string) => {
    const q = new Queue(queue, { connection: stack.redis, prefix: stack.prefix });
    const jobs = await q.getJobs(['waiting', 'delayed', 'active', 'completed']);
    await q.close();
    return jobs;
  };
  const feed = (...made: unknown[]) => insertOutbox(stack.as('indexer'), made.map(row));
  const clear = () => sql`DELETE FROM system.outbox`.execute(stack.owner);

  it('dispatches in order under derived ids and marks the rows once the queue has them; a second run changes nothing', async () => {
    await clear();
    await feed(events.pool(1), events.token(2), events.wallet(3), events.pool(4));
    const outbox = createOutbox(stack.as('worker'), stack.queues(), settings);
    await outbox.handler({}, { signal: new AbortController().signal, attempt: 1 });
    expect(await undispatched()).toBe(0);
    const enrich = await waiting(JOBS.enrich.queue);
    expect(enrich).toHaveLength(3);
    expect(await waiting(JOBS['wallet-backfill'].queue)).toHaveLength(1);

    // Run twice: put every row back and dispatch again; the same ids are the same jobs.
    await sql`UPDATE system.outbox SET dispatched_at = NULL`.execute(stack.owner);
    await outbox.handler({}, { signal: new AbortController().signal, attempt: 1 });
    expect((await waiting(JOBS.enrich.queue)).map((j) => j.id).sort()).toEqual(enrich.map((j) => j.id).sort());
    expect(await waiting(JOBS['wallet-backfill'].queue)).toHaveLength(1);
    expect(await undispatched()).toBe(0);
  });

  it('marks nothing when the queue fails, and the retry finishes the batch', async () => {
    await clear();
    await feed(events.token(10), events.token(11), events.token(12));
    const real = stack.queues({ prefix: `${stack.prefix}-partial` });
    let calls = 0;
    const flaky: Queues = {
      ...real,
      enqueueMany: async (jobs) => {
        if (++calls === 1) throw new Error('redis down');
        return real.enqueueMany(jobs);
      },
    };
    const worker = stack.as('worker');
    await expect(
      createOutbox(worker, flaky, settings).handler({}, { signal: new AbortController().signal, attempt: 1 }),
    ).rejects.toThrow('redis down');
    expect(await undispatched()).toBe(3);
    await createOutbox(worker, real, settings).handler({}, { signal: new AbortController().signal, attempt: 1 });
    expect(await undispatched()).toBe(0);
    const q = new Queue(JOBS.enrich.queue, { connection: stack.redis, prefix: `${stack.prefix}-partial` });
    expect(await q.getJobCountByTypes('waiting')).toBe(3);
    await q.close();
  });

  it('rolls the batch back and frees its rows when the job is aborted while the queue does not answer', async () => {
    await clear();
    await feed(events.token(20), events.token(21));
    const real = stack.queues({ prefix: `${stack.prefix}-hung` });
    const hung: Queues = { ...real, enqueueMany: () => new Promise(() => {}) };
    const worker = stack.as('worker');
    const stop = new AbortController();
    const running = createOutbox(worker, hung, settings).handler({}, { signal: stop.signal, attempt: 1 });
    const failed = expect(running).rejects.toThrow('timed out');
    await sleep(200);
    stop.abort(new Error('timed out'));
    await failed;
    expect(await undispatched()).toBe(2);
    await createOutbox(worker, real, settings).handler({}, { signal: new AbortController().signal, attempt: 1 });
    expect(await undispatched()).toBe(0);
  });

  it('parks a row of an unknown version with its reason and still dispatches the rows behind it', async () => {
    await clear();
    const prefix = `${stack.prefix}-poison`;
    await feed({ ...events.wallet(20), v: 2 }, events.wallet(21));
    const queues = stack.queues({ prefix });
    await createOutbox(stack.as('worker'), queues, settings).handler(
      {},
      { signal: new AbortController().signal, attempt: 1 },
    );
    expect(await undispatched()).toBe(0);
    const dead = new Queue(JOBS['outbox-dispatch'].deadLetter, { connection: stack.redis, prefix });
    const [parked] = await dead.getJobs(['waiting']);
    expect(parked?.data.reason).toMatch(/^invalid payload: /);
    expect(parked?.data.jobId).toMatch(/^outbox\.\d+$/);
    await dead.close();
    const wallets = new Queue(JOBS['wallet-backfill'].queue, { connection: stack.redis, prefix });
    expect(await wallets.getJobCountByTypes('waiting')).toBe(1);
    await wallets.close();
  });

  it('adds a batch of rows in one call to the queues, not one per row', async () => {
    await clear();
    const real = stack.queues({ prefix: `${stack.prefix}-bulk` });
    const enqueueMany = vi.fn(real.enqueueMany);
    await feed(events.pool(30), events.token(31), events.wallet(32), events.pool(33));
    await createOutbox(stack.as('worker'), { ...real, enqueueMany }, settings).handler(
      {},
      { signal: new AbortController().signal, attempt: 1 },
    );
    expect(enqueueMany).toHaveBeenCalledOnce();
    expect(enqueueMany.mock.calls[0]?.[0]).toHaveLength(4);
    expect(await undispatched()).toBe(0);
  });

  it('lets two dispatchers share a backlog without taking a row twice', async () => {
    await clear();
    const prefix = `${stack.prefix}-pair`;
    await feed(...Array.from({ length: 40 }, (_, n) => events.token(100 + n)));
    const queues = stack.queues({ prefix });
    const handle = () =>
      createOutbox(stack.as('worker'), queues, () => ({ ...settings(), batch: 5 })).handler(
        {},
        { signal: new AbortController().signal, attempt: 1 },
      );
    await Promise.all([handle(), handle()]);
    expect(await undispatched()).toBe(0);
    const q = new Queue(JOBS.enrich.queue, { connection: stack.redis, prefix });
    expect(await q.getJobCountByTypes('waiting')).toBe(40);
    await q.close();
  });

  it('rebuilds a lost queue from Postgres and runs every job once', async () => {
    await clear();
    const prefix = `${stack.prefix}-lost`;
    const queues = stack.queues({ prefix });
    const worker = stack.as('worker');
    const outbox = createOutbox(worker, queues, settings);
    await ensureEpoch({ db: worker, redis: stack.redis, prefix, rebuild: outbox.rebuild });
    await feed(events.pool(30), events.token(31), events.wallet(32));
    await outbox.handler({}, { signal: new AbortController().signal, attempt: 1 });

    // The queue Redis loses everything before any job ran.
    const keys = await stack.redis.keys(`${prefix}:*`);
    await stack.redis.del(...keys);
    expect(await ensureEpoch({ db: worker, redis: stack.redis, prefix, rebuild: outbox.rebuild })).toBe('rebuilt');

    const enrich = vi.fn(async () => undefined);
    const backfill = vi.fn(async () => undefined);
    queues.start(['enrich', 'wallet-backfill'], { enrich, 'wallet-backfill': backfill });
    await until(() => enrich.mock.calls.length >= 2 && backfill.mock.calls.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(enrich).toHaveBeenCalledTimes(2);
    expect(backfill).toHaveBeenCalledTimes(1);
  });

  it('runs on its schedule: a row written later is dispatched without being asked', async () => {
    await clear();
    const prefix = `${stack.prefix}-scheduled`;
    const queues = stack.queues({ prefix });
    const outbox = createOutbox(stack.as('worker'), queues, settings);
    const enrich = vi.fn(async () => undefined);
    queues.start(['outbox-dispatch', 'enrich'], { 'outbox-dispatch': outbox.handler, enrich });
    await outbox.schedule();
    await outbox.schedule();
    await feed(events.token(40));
    // The job runs once the queue has it; the row is marked a moment later, when the batch commits.
    await until(async () => enrich.mock.calls.length > 0 && (await undispatched()) === 0);
    expect(enrich).toHaveBeenCalledTimes(1);
  });
});
