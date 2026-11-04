import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { holdLease, runLeased } from '../../src/lease.ts';
import { openStack, type Stack } from '../fakes/stack.ts';
import { sleep, until } from '../fakes/wait.ts';

const timing = { ttl_ms: 600, renew_ms: 100, drain_ms: 300 };
// Room for a slow round trip on a busy runner: this test asserts that renewal keeps the lease, not how fast it is.
const roomy = { ttl_ms: 2_000, renew_ms: 100, drain_ms: 1_500 };
const key = (scope: string, holder: string) => ({ kind: 'refresh', scope, holder }) as const;

describe('lease', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());
  const db = () => stack.as('worker');

  it('is held by one holder, kept past its ttl by renewal, and free again after release', async () => {
    const worker = db();
    const first = await holdLease(worker, key('a', 'one'), roomy, vi.fn());
    expect(first).toBeDefined();
    expect(await holdLease(worker, key('a', 'two'), roomy, vi.fn())).toBeUndefined();
    await sleep(roomy.ttl_ms * 1.5);
    expect(first?.signal.reason).toBeUndefined();
    expect(await holdLease(worker, key('a', 'two'), roomy, vi.fn())).toBeUndefined();
    await first?.release();
    const second = await holdLease(worker, key('a', 'two'), roomy, vi.fn());
    expect(second).toBeDefined();
    await second?.release();
  });

  it('aborts the holder when another process took the lease', async () => {
    const worker = db();
    const held = await holdLease(worker, key('b', 'one'), timing, vi.fn());
    await stack.owner.updateTable('system.indexer_lease').set({ holder: 'other' }).where('scope', '=', 'b').execute();
    await until(() => held?.signal.aborted);
    expect(String(held?.signal.reason)).toMatch(/lease refresh\/b lost: taken or lapsed/);
  });

  it('aborts the holder within drain_ms when renewals fail, before the lease can lapse', async () => {
    const lost = stack.as('worker');
    const errors = vi.fn();
    const held = await holdLease(lost, key('c', 'one'), timing, errors);
    const started = Date.now();
    await lost.destroy();
    await until(() => held?.signal.aborted);
    expect(Date.now() - started).toBeLessThan(timing.ttl_ms);
    expect(String(held?.signal.reason)).toMatch(/not renewed in time/);
    expect(errors).toHaveBeenCalled();
  });

  it('runs the work under the lease, starts over after a loss, and stops when told', async () => {
    const worker = db();
    const stop = new AbortController();
    const runs: AbortSignal[] = [];
    const done = runLeased(
      worker,
      key('d', 'one'),
      timing,
      async (signal) => {
        runs.push(signal);
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      },
      stop.signal,
      vi.fn(),
    );
    await until(() => runs.length === 1);
    await stack.owner.updateTable('system.indexer_lease').set({ holder: 'other' }).where('scope', '=', 'd').execute();
    await until(() => runs[0]?.aborted);
    // The other holder never renews, so its lease lapses and the loop takes it back.
    await until(() => runs.length === 2);
    stop.abort();
    await done;
    expect(runs[1]?.aborted).toBe(true);
  });
});
