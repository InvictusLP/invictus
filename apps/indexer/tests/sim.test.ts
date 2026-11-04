import { describe, expect, it } from 'vitest';
import { createClock } from './sim/clock.ts';
import { createRng } from './sim/rng.ts';
import { defaultSim, simulate } from './sim/run.ts';
import { createStorage } from './sim/storage.ts';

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
    // Seed 1046 halts both runners; seed 1000 halts none.
    const halted = await simulate(1046);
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
