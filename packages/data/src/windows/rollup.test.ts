import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Rollup } from './rollup.ts';
import { TimingWheel } from './wheel.ts';
import { alignDown, WINDOW_IDS, WINDOWS } from './windows.ts';

const START = 1_700_000_040;
const ops = fc.array(
  fc.record({
    dt: fc.integer({ min: 0, max: 20_000 }),
    lag: fc.integer({ min: 0, max: 200_000 }),
    pool: fc.constantFrom('a', 'b'),
    delta: fc.tuple(fc.bigInt({ min: 0n, max: 9n }), fc.bigInt({ min: 0n, max: 10n ** 20n })),
    probe: fc.boolean(),
  }),
  { maxLength: 60 },
);

describe('Rollup', () => {
  it('equals a direct sum over each window and the window before, at every step', () => {
    fc.assert(
      fc.property(ops, (list) => {
        const rollup = new Rollup(2, START);
        const events: { pool: string; time: number; delta: readonly bigint[] }[] = [];
        let now = START;
        for (const op of list) {
          now += op.dt;
          if (op.probe) rollup.tick(now);
          else {
            const time = Math.max(START, now - op.lag);
            rollup.add(op.pool, time, op.delta, now);
            events.push({ pool: op.pool, time, delta: op.delta });
          }
          for (const pool of ['a', 'b'])
            for (const id of WINDOW_IDS) {
              const { length, bucket } = WINDOWS[id];
              const n = alignDown(now, bucket);
              const sum = (lo: number, hi: number) =>
                events
                  .filter((e) => e.pool === pool && alignDown(e.time, bucket) > lo && alignDown(e.time, bucket) <= hi)
                  .reduce<bigint[]>((acc, e) => acc.map((x, i) => x + (e.delta[i] as bigint)), [0n, 0n]);
              expect(rollup.read(pool, id)).toEqual({ cur: sum(n - length, n), prev: sum(n - 2 * length, n - length) });
            }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('reports each pool whose window changed once per tick', () => {
    const rollup = new Rollup(1, 0);
    expect([...rollup.add('p', 60, [1n], 60)]).toEqual(['p']);
    // The 5m window drops the bucket into the window before at 360 s, and the 1h window much later.
    expect([...rollup.tick(360)]).toEqual(['p']);
    expect(rollup.read('p', '5m')).toEqual({ cur: [0n], prev: [1n] });
    expect(rollup.read('p', '1h')).toEqual({ cur: [1n], prev: [0n] });
    expect([...rollup.tick(361)]).toEqual([]);
  });

  it('adds to one entry for a bucket added twice and ignores a bucket older than both windows', () => {
    const rollup = new Rollup(1, 0);
    rollup.add('p', 100_000, [1n], 100_000);
    rollup.add('p', 100_010, [2n], 100_010);
    expect(rollup.read('p', '5m').cur).toEqual([3n]);
    rollup.add('p', 1, [5n], 100_020);
    expect(rollup.read('p', '5m')).toEqual({ cur: [3n], prev: [0n] });
    expect(() => rollup.add('p', 200_000, [1n], 100_020)).toThrow(RangeError);
    expect(() => rollup.add('p', 100_020, [1n, 2n], 100_020)).toThrow(RangeError);
  });
});

describe('TimingWheel', () => {
  it('catches up every minute in order, merges a key and keeps entries whose time has not come', () => {
    const wheel = new TimingWheel<number>(0, 4);
    const sum = (a: number, b: number) => a + b;
    wheel.schedule('x', 120, 1, sum);
    wheel.schedule('x', 120, 2, sum);
    wheel.schedule('late', 360, 7, sum); // same slot as minute 2 on a 4-slot wheel
    const seen: [string, number, number][] = [];
    wheel.advance(240, (k, at, v) => seen.push([k, at, v]));
    expect(seen).toEqual([['x', 120, 3]]);
    wheel.advance(360, (k, at, v) => seen.push([k, at, v]));
    expect(seen.at(-1)).toEqual(['late', 360, 7]);
    expect(wheel.size).toBe(0);
    expect(() => wheel.advance(60, () => {})).toThrow(RangeError);
    expect(() => wheel.schedule('past', 360, 1, sum)).toThrow(RangeError);
  });

  it('takes a gap longer than the wheel exactly, firing entries a lap ahead in order', () => {
    const wheel = new TimingWheel<number>(0, 4);
    const keep = (a: number) => a;
    wheel.schedule('near', 120, 1, keep);
    wheel.schedule('lap', 120 + 4 * 60 * 3, 2, keep); // three laps ahead, same slot
    const seen: number[] = [];
    wheel.advance(60 * 60 * 24 * 7, (_k, at) => seen.push(at));
    expect(seen).toEqual([120, 840]);
    expect(wheel.clock).toBe(60 * 60 * 24 * 7);
    expect(wheel.size).toBe(0);
  });
});

describe('Rollup after a long gap', () => {
  it('keeps working after more than two days without a tick', () => {
    const rollup = new Rollup(1, 0);
    rollup.add('p', 0, [5n], 0);
    const later = 3 * 86_400;
    rollup.add('p', later, [2n], later);
    for (const id of WINDOW_IDS) expect(rollup.read('p', id)).toEqual({ cur: [2n], prev: [0n] });
  });
});
