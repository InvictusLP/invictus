import { describe, expect, it } from 'vitest';
import { createClock } from '../../../tests/sim/clock.ts';
import { createRng } from '../../../tests/sim/rng.ts';
import { type LeaseOutcome, type LeasePort, withLease } from './lease.ts';
import { defaultRuntimeSettings } from './settings.ts';

const settings = () => defaultRuntimeSettings;
const { leaseRenewMs, leaseStopMs } = defaultRuntimeSettings;

/** A port that answers from a script and counts what was asked. */
function port(script: { acquire?: boolean[]; renew?: (call: number) => Promise<boolean> }) {
  const calls = { acquire: 0, renew: 0, release: 0 };
  const lease: LeasePort = {
    acquire: async () => script.acquire?.[calls.acquire++] ?? true,
    renew: (_ttl) => (script.renew ?? (async () => true))(++calls.renew),
    release: async () => {
      calls.release++;
    },
  };
  return { lease, calls };
}

/** Runs `withLease` with work that waits for its signal; returns what `advance` lets happen. */
function harness(lease: LeasePort) {
  const clock = createClock(createRng(1));
  const stopping = new AbortController();
  const events: string[] = [];
  let outcome: LeaseOutcome | undefined;
  const done = withLease(lease, clock, settings, stopping.signal, async (owned) => {
    events.push('work');
    await new Promise<void>((resolve) => owned.addEventListener('abort', () => resolve(), { once: true }));
    events.push('work ended');
  }).then((value) => {
    outcome = value;
  });
  return { clock, stopping, events, done, outcome: () => outcome };
}

describe('withLease', () => {
  it('stands by while another process holds the lease, then runs the work', async () => {
    const { lease, calls } = port({ acquire: [false, false, true] });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs - 1);
    expect(h.events).toEqual([]);
    await h.clock.advance(2 * leaseRenewMs);
    expect(calls.acquire).toBe(3);
    expect(h.events).toEqual(['work']);
    h.stopping.abort();
    await h.done;
  });

  it('renews on its interval and releases when stopped', async () => {
    const { lease, calls } = port({});
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs * 3 + 1);
    expect(calls.renew).toBe(3);
    h.stopping.abort();
    await h.done;
    expect([h.outcome(), calls.release, h.events]).toEqual(['released', 1, ['work', 'work ended']]);
  });

  it('stops the work when a renewal is answered "not yours"', async () => {
    const { lease, calls } = port({ renew: async (call) => call < 2 });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs * 2 + 1);
    await h.done;
    expect([h.outcome(), h.events, calls.release]).toEqual(['lost', ['work', 'work ended'], 1]);
  });

  it('stops before the lease can lapse when a renewal hangs', async () => {
    const { lease } = port({ renew: (call) => (call === 1 ? Promise.resolve(true) : new Promise<boolean>(() => {})) });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs + 1);
    expect(h.events).toEqual(['work']);
    // The first renewal confirmed at 5 s; the second hangs, so the holder stops 10 s after that confirmation.
    await h.clock.advance(leaseStopMs - 2);
    expect(h.outcome()).toBeUndefined();
    await h.clock.advance(2);
    await h.done;
    expect(h.outcome()).toBe('lost');
  });

  it('survives a renewal that fails once', async () => {
    const { lease, calls } = port({
      renew: async (call) => {
        if (call === 2) throw new Error('database unavailable');
        return true;
      },
    });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs * 6 + 1);
    expect([h.outcome(), calls.renew]).toEqual([undefined, 6]);
    h.stopping.abort();
    await h.done;
  });

  it('stops when renewals keep failing until the stop time', async () => {
    const { lease, calls } = port({
      renew: async (call) => {
        if (call > 1) throw new Error('database unavailable');
        return true;
      },
    });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs * 3 + 1);
    await h.done;
    // Confirmed at 5 s; failed at 10 s, 12.5 s (half the interval later) and 15 s, 10 s after the confirmation: stop.
    expect([h.outcome(), calls.renew]).toEqual(['lost', 4]);
  });

  it('stops at once, as released, when told to while a renewal hangs', async () => {
    const { lease, calls } = port({ renew: () => new Promise<boolean>(() => {}) });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs + 1);
    h.stopping.abort();
    await h.done;
    expect([h.outcome(), calls.release]).toEqual(['released', 1]);
  });

  it('returns released without running when stopped while on standby', async () => {
    const { lease, calls } = port({ acquire: [false, false, false] });
    const h = harness(lease);
    await h.clock.advance(leaseRenewMs);
    h.stopping.abort();
    await h.done;
    expect([h.outcome(), h.events, calls.release]).toEqual(['released', [], 0]);
  });

  it('gives the lease back and runs nothing when stopped while the acquire was in flight', async () => {
    const stopping = new AbortController();
    const { lease, calls } = port({});
    const slow: LeasePort = {
      ...lease,
      acquire: async (ttl) => {
        const taken = await lease.acquire(ttl);
        stopping.abort();
        return taken;
      },
    };
    let ran = false;
    const outcome = await withLease(slow, createClock(createRng(1)), settings, stopping.signal, async () => {
      ran = true;
    });
    expect([outcome, ran, calls.release]).toEqual(['released', false, 1]);
  });

  it('does not let a failed release hide how the work ended', async () => {
    const { lease } = port({});
    const failing: LeasePort = {
      ...lease,
      release: async () => {
        throw new Error('database unavailable');
      },
    };
    const clock = createClock(createRng(1));
    const stopping = new AbortController();
    const done = withLease(failing, clock, settings, stopping.signal, async () => {
      throw new Error('work failed');
    });
    await expect(done).rejects.toThrow('work failed');
  });
});
