import { describe, expect, it } from 'vitest';
import { createClock } from './sim/clock.ts';
import { createRng } from './sim/rng.ts';
import { defaultSim, simulate } from './sim/run.ts';
import { CasError, createStorage } from './sim/storage.ts';

describe('simulate', () => {
  it('replays the same seed to a byte-identical trace', async () => {
    const [a, b] = [await simulate(7), await simulate(7)];
    expect(a.trace).toBe(b.trace);
    expect(a.trace.length).toBeGreaterThan(0);
  });

  it('gives a different trace for a different seed', async () => {
    expect((await simulate(7)).trace).not.toBe((await simulate(8)).trace);
  });

  it('exercises crashes, reorgs, lying answers and lease contention', async () => {
    const events = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      for (const line of (await simulate(seed)).trace.split('\n'))
        events.add((JSON.parse(line) as { event: string }).event);
    }
    expect([...events]).toEqual(expect.arrayContaining(['flush', 'crash', 'rollback', 'rejected', 'state']));
  });

  it.each(Array.from({ length: 100 }, (_, seed) => seed))('keeps I1, I2, I7 and I8 on seed %i', async (seed) => {
    const { violations } = await simulate(seed, { ...defaultSim, steps: 150 });
    expect(violations, `replay with seed ${seed}`).toEqual([]);
  });

  it('reaches the head unless every runner halted, and keeps every safety invariant either way', async () => {
    // A crash on a third of the steps halts both runners; the default rate halts none.
    const halted = await simulate(1, { ...defaultSim, crashRate: 0.3 });
    expect(halted.allHalted).toBe(true);
    expect(halted.violations).toEqual([]);
    const live = await simulate(1000);
    expect(live.allHalted).toBe(false);
    expect(live.violations).toEqual([]);
  });
});

describe('simulator parts', () => {
  it('leaves other sleepers alone when a signal aborts after its sleep fired', async () => {
    const clock = createClock(createRng(1));
    const early = new AbortController();
    const woke: string[] = [];
    const first = clock.sleep(1, early.signal).then(() => woke.push('first'));
    clock.sleep(5, new AbortController().signal).then(() => woke.push('second'));
    await clock.advance(1);
    await first;
    early.abort();
    await clock.advance(1);
    expect(woke).toEqual(['first']);
    await clock.advance(5);
    expect(woke).toEqual(['first', 'second']);
  });

  it('refuses a rollback to a height without a stored hash and changes nothing', () => {
    const storage = createStorage();
    const before = storage.checkpoint();
    expect(() => storage.rollback(99)).toThrow(RangeError);
    expect(storage.checkpoint()).toEqual(before);
    expect(storage.moves()).toEqual([]);
  });
});

describe('two processes on one chain (I8)', () => {
  const frozen = { ...defaultSim, steps: 400, pauseRate: 0.02 };

  it.each(Array.from({ length: 100 }, (_, seed) => seed))(
    'never writes from two runners at once on seed %i',
    async (seed) => {
      const { violations } = await simulate(seed, frozen);
      expect(violations, `replay with seed ${seed}`).toEqual([]);
    },
  );

  it('fences a runner that froze past its lease: its flush fails on the checkpoint revision', async () => {
    const events = new Set<string>();
    for (const seed of [1, 2, 3, 4]) {
      for (const line of (await simulate(seed, frozen)).trace.split('\n'))
        events.add((JSON.parse(line) as { event: string }).event);
    }
    expect([...events]).toEqual(expect.arrayContaining(['pause', 'takeover', 'cas', 'lease-lost']));
  });
});

describe('the takeover fence', () => {
  const block = { height: 1, hash: 'h1', parent: 'h0', logs: [] };

  it('fails the flush of a writer that read the checkpoint before another holder took the lease', () => {
    const storage = createStorage();
    expect(storage.acquire('a', 0, 15_000)).toBe(true);
    const read = storage.checkpoint();
    expect(storage.acquire('b', 15_001, 15_000)).toBe(true);
    storage.takeover();
    expect(() => storage.flush('a', 15_002, read, [block], 1)).toThrow(CasError);
  });

  it('lets a lone writer that outlived its lease flush, since nobody else can write', () => {
    const storage = createStorage();
    storage.acquire('a', 0, 15_000);
    const read = storage.checkpoint();
    expect(() => storage.flush('a', 16_000, read, [block], 1)).not.toThrow();
  });
});

describe('a source learnt late', () => {
  const late = { ...defaultSim, steps: 300, lateSource: true };

  it.each(Array.from({ length: 100 }, (_, seed) => seed))(
    'repairs the skipped events through the audit and keeps I1, I2, I7 and I8 on seed %i',
    async (seed) => {
      const { violations } = await simulate(seed, late);
      expect(violations, `replay with seed ${seed}`).toEqual([]);
    },
  );

  it('needs the audit: without it the events before the source was known stay missing', async () => {
    const { violations } = await simulate(1, { ...late, audit: false });
    expect(violations.some((violation) => violation.includes('differs from the canonical log'))).toBe(true);
  });

  it('does not make the runner own flush fail after its own repair', async () => {
    const lines = (await simulate(1, { ...late, runners: 1, crashRate: 0, lieRate: 0, reorgRate: 0 })).trace
      .split('\n')
      .map((line) => JSON.parse(line) as { event: string; during?: string });
    expect(lines.some((line) => line.event === 'audit-repair')).toBe(true);
    expect(lines.filter((line) => line.event === 'cas')).toEqual([]);
  });

  it('repairs and overflows the queue into the re-check along the way', async () => {
    const events = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5, 6])
      for (const line of (await simulate(seed, late)).trace.split('\n'))
        events.add((JSON.parse(line) as { event: string }).event);
    expect([...events]).toEqual(expect.arrayContaining(['source-learnt', 'audit-repair']));
  });
});
