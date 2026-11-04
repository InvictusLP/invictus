import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { defaultRuntimeSettings, type RuntimeSettings, runtimeSettingsSchema } from './settings.ts';
import { drain } from './shutdown.ts';
import { type Clock, supervise } from './supervisor.ts';

const chain = createChainId('eip155:4663');

/** A virtual clock: `sleep` advances time and records the wait; `random` replays a list. */
function fakeClock(randoms: readonly number[] = []) {
  let time = 0;
  let draw = 0;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => time,
    sleep: (ms, signal) => {
      if (signal.aborted) return Promise.resolve();
      sleeps.push(ms);
      time += ms;
      return Promise.resolve();
    },
    random: () => randoms[draw++ % Math.max(randoms.length, 1)] ?? 0,
  };
  return { clock, sleeps, advance: (ms: number) => (time += ms) };
}

const harness = (settings: RuntimeSettings = defaultRuntimeSettings) => {
  const crashes: number[] = [];
  const halts: unknown[] = [];
  return {
    crashes,
    halts,
    options: (run: Parameters<typeof supervise>[0]['run'], clock: Clock) => ({
      chain,
      run,
      clock,
      settings: () => settings,
      onCrash: (event: { restartInMs: number }) => crashes.push(event.restartInMs),
      onHalt: (event: { error: unknown }) => halts.push(event.error),
    }),
  };
};

describe('supervise', () => {
  it('restarts a crashed runner and stops when told to', async () => {
    const { clock } = fakeClock();
    const h = harness();
    const stopping = new AbortController();
    let runs = 0;
    const result = await supervise(
      h.options(async () => {
        runs += 1;
        if (runs < 3) throw new Error('boom');
        stopping.abort();
      }, clock),
      stopping.signal,
    );
    expect(result).toBe('stopped');
    expect(runs).toBe(3);
    expect(h.crashes).toHaveLength(2);
  });

  it('draws each wait from [min, previous × factor], capped at the maximum', async () => {
    // random 1 takes the top of the range: 1 s, then up to 3 s, 9 s, 27 s, 60 s (capped).
    const { clock, advance } = fakeClock([0.9999999]);
    const h = harness({ ...defaultRuntimeSettings, crashLimit: 100 });
    const stopping = new AbortController();
    let runs = 0;
    await supervise(
      h.options(async () => {
        advance(30_000);
        runs += 1;
        if (runs === 7) stopping.abort();
        throw new Error('boom');
      }, clock),
      stopping.signal,
    );
    const waits = h.crashes;
    expect(waits.slice(0, 5).map((ms) => Math.round(ms / 1000))).toEqual([3, 9, 27, 60, 60]);
    expect(Math.max(...waits)).toBeLessThanOrEqual(60_000);
    const low = fakeClock([0]);
    const lowRun = harness({ ...defaultRuntimeSettings, crashLimit: 100 });
    const stop2 = new AbortController();
    let n = 0;
    await supervise(
      lowRun.options(async () => {
        if (++n === 4) stop2.abort();
        throw new Error('boom');
      }, low.clock),
      stop2.signal,
    );
    expect(lowRun.crashes.every((ms) => ms === 1000)).toBe(true);
  });

  it('halts the chain after five crashes in ten minutes', async () => {
    const { clock } = fakeClock([0]);
    const h = harness();
    let runs = 0;
    const result = await supervise(
      h.options(async () => {
        runs += 1;
        throw new Error(`crash ${runs}`);
      }, clock),
      new AbortController().signal,
    );
    expect(result).toBe('halted');
    expect(runs).toBe(5);
    expect(h.halts).toHaveLength(1);
    expect(h.crashes).toHaveLength(4);
  });

  it('does not halt when the crashes are spread past the window', async () => {
    const { clock, advance } = fakeClock([0]);
    const h = harness();
    const stopping = new AbortController();
    let runs = 0;
    await supervise(
      h.options(async () => {
        advance(150_000); // five crashes span more than ten minutes
        if (++runs === 8) stopping.abort();
        throw new Error('boom');
      }, clock),
      stopping.signal,
    );
    expect(h.halts).toEqual([]);
    expect(runs).toBe(8);
  });

  it('starts the backoff and the crash count over after a healthy run', async () => {
    const { clock, advance } = fakeClock([0.9999999]);
    const h = harness();
    const stopping = new AbortController();
    let runs = 0;
    await supervise(
      h.options(async () => {
        runs += 1;
        if (runs === 4) advance(defaultRuntimeSettings.healthyMs);
        if (runs === 6) stopping.abort();
        throw new Error('boom');
      }, clock),
      stopping.signal,
    );
    expect(h.halts).toEqual([]);
    expect(Math.round((h.crashes[3] ?? 0) / 1000)).toBe(3); // back to the shortest range after the healthy run
  });

  it('treats a runner that returns without being stopped as a crash', async () => {
    const { clock } = fakeClock([0]);
    const h = harness();
    const result = await supervise(
      h.options(async () => {}, clock),
      new AbortController().signal,
    );
    expect(result).toBe('halted');
  });

  it('gives each run its own abort signal, aborted when it ends', async () => {
    const { clock } = fakeClock([0]);
    const h = harness({ ...defaultRuntimeSettings, crashLimit: 2 });
    const signals: AbortSignal[] = [];
    await supervise(
      h.options(async (_chain, signal) => {
        signals.push(signal);
        throw new Error('boom');
      }, clock),
      new AbortController().signal,
    );
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});

describe('drain', () => {
  it('reports drained once every runner has finished', async () => {
    const clock: Pick<Clock, 'sleep'> = {
      sleep: (_ms, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve())),
    };
    expect(await drain([Promise.resolve(), Promise.reject(new Error('x'))], 20_000, clock)).toEqual({ drained: true });
  });

  it('gives up at the timeout and says so', async () => {
    const clock: Pick<Clock, 'sleep'> = { sleep: () => Promise.resolve() };
    expect(await drain([new Promise(() => {})], 20_000, clock)).toEqual({ drained: false });
  });
});

describe('runtime settings', () => {
  it('accepts the defaults, which carry the stated limits', () => {
    expect(runtimeSettingsSchema.parse(defaultRuntimeSettings)).toEqual(defaultRuntimeSettings);
    expect(defaultRuntimeSettings).toMatchObject({ crashLimit: 5, crashWindowMs: 600_000, drainTimeoutMs: 20_000 });
    expect(defaultRuntimeSettings).toMatchObject({ leaseTtlMs: 15_000, leaseRenewMs: 5000, leaseStopMs: 10_000 });
  });

  it.each([
    { backoffMinMs: 10 },
    { backoffMinMs: 50_000, backoffMaxMs: 2000 },
    { crashLimit: 1 },
    { drainTimeoutMs: 0 },
    { leaseStopMs: 4000 },
    { leaseStopMs: 16_000 },
    { leaseRenewMs: 10_000 },
    { unknown: 1 },
  ])('rejects %j', (patch) => {
    expect(runtimeSettingsSchema.safeParse({ ...defaultRuntimeSettings, ...patch }).success).toBe(false);
  });
});
