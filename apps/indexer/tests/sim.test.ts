import { describe, expect, it } from 'vitest';
import { defaultSim, simulate } from './sim/run.ts';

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

  it.each(Array.from({ length: 50 }, (_, seed) => seed))('keeps I1, I2, I7 and I8 on seed %i', async (seed) => {
    const { violations } = await simulate(seed, { ...defaultSim, steps: 150 });
    expect(violations, `replay with seed ${seed}`).toEqual([]);
  });
});
