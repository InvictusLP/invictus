import type { SolanaAccount } from '@invictus/chains';
import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { createClock } from '../../../tests/sim/clock.ts';
import { createRng } from '../../../tests/sim/rng.ts';
import type { LeasePort } from '../../engine/runtime/lease.ts';
import { defaultRuntimeSettings } from '../../engine/runtime/settings.ts';
import { createSolanaRunner, type SolanaEvent } from './runner.ts';
import { defaultSolanaSettings } from './settings.ts';
import type { AccountChange } from './tail.ts';

const chain = createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
const account = (...data: number[]): SolanaAccount => ({ owner: 'P', lamports: 1n, data: new Uint8Array(data) });
const { pollMs } = defaultSolanaSettings;

function harness(options: { apply?: (changes: readonly AccountChange[]) => Promise<void>; refreshMs?: number } = {}) {
  const clock = createClock(createRng(1));
  const world = new Map<string, SolanaAccount | null>([['a', account(1)]]);
  let fail = false;
  let slot = 100;
  const events: SolanaEvent[] = [];
  const applied: AccountChange[][] = [];
  const watchedCalls: number[] = [];
  const lease: LeasePort = { acquire: async () => true, renew: async () => true, release: async () => undefined };
  const stopping = new AbortController();
  const runner = createSolanaRunner({
    lease,
    clock,
    read: async (keys) => {
      if (fail) throw new Error('down');
      return { slot: ++slot, accounts: keys.map((key) => world.get(key) ?? null) };
    },
    watched: async () => {
      watchedCalls.push(clock.now());
      return ['a'];
    },
    apply: options.apply ?? (async (changes) => void applied.push([...changes])),
    settings: {
      runtime: () => defaultRuntimeSettings,
      solana: () => ({ ...defaultSolanaSettings, degradedAfter: 2 }),
      refreshMs: () => options.refreshMs ?? 5_000,
    },
    report: (event) => events.push(event),
  });
  const done = runner(chain, stopping.signal);
  return { clock, world, events, applied, watchedCalls, stopping, done, setFail: (v: boolean) => (fail = v) };
}

describe('createSolanaRunner', () => {
  it('applies an account once, then only its changes, one poll every pollMs', async () => {
    const h = harness();
    await h.clock.advance(1);
    expect(h.applied.map((c) => c.map((x) => x.key))).toEqual([['a']]);
    await h.clock.advance(pollMs * 2);
    expect(h.applied).toHaveLength(1);
    h.world.set('a', account(2));
    await h.clock.advance(pollMs);
    expect(h.applied).toHaveLength(2);
    expect(h.applied[1]?.[0]?.account?.data).toEqual(new Uint8Array([2]));
    h.stopping.abort();
    await h.done;
  });

  it('reports degraded after failed polls and live again on a success, never dropping the failure', async () => {
    const h = harness();
    await h.clock.advance(1);
    h.setFail(true);
    await h.clock.advance(pollMs * 2);
    h.setFail(false);
    await h.clock.advance(pollMs);
    const types = h.events
      .filter((e) => e.type !== 'poll')
      .map((e) => (e.type === 'state' ? `${e.from}>${e.to}` : e.type));
    expect(types).toEqual(['failed', 'live>degraded', 'failed', 'degraded>live']);
    h.stopping.abort();
    await h.done;
  });

  it('asks for the watched accounts again every refreshMs', async () => {
    const h = harness({ refreshMs: 3_000 });
    await h.clock.advance(pollMs * 7 + 1);
    expect(h.watchedCalls.length).toBeGreaterThanOrEqual(2);
    expect(h.watchedCalls.length).toBeLessThanOrEqual(3);
    h.stopping.abort();
    await h.done;
  });

  it('ends the run with the failure when apply throws, so the supervisor restarts it', async () => {
    const h = harness({
      apply: async () => {
        throw new Error('write failed');
      },
    });
    const settled = h.done.then(
      () => 'returned',
      (error: Error) => error.message,
    );
    await h.clock.advance(1);
    expect(await settled).toBe('write failed');
  });
});
