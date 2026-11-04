import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DistinctTraders } from './traders.ts';
import { alignDown, WINDOW_IDS, WINDOWS } from './windows.ts';

const START = 1_700_000_007;
const ops = fc.array(
  fc.record({
    dt: fc.integer({ min: 0, max: 30_000 }),
    trader: fc.constantFrom('t0', 't1', 't2', 't3', 't4', 't5'),
    swap: fc.boolean(),
  }),
  { maxLength: 80 },
);

describe('DistinctTraders', () => {
  it('records the boundary at a bucket-aligned start after a swap there', () => {
    const traders = new DistinctTraders(60);
    traders.see('a', 60);
    expect(traders.read(360)['5m']).toEqual({ cur: 0, prev: 1 });
  });

  it('equals a Set of the window’s traders at every step, for the window and the window before', () => {
    fc.assert(
      fc.property(ops, (list) => {
        const traders = new DistinctTraders(START);
        const swaps: { trader: string; time: number }[] = [];
        let now = START;
        for (const op of list) {
          now += op.dt;
          if (op.swap) {
            traders.see(op.trader, now);
            swaps.push({ trader: op.trader, time: now });
          }
          const counts = traders.read(now);
          for (const id of WINDOW_IDS) {
            const { length, bucket } = WINDOWS[id];
            const distinct = (lo: number, hi: number) =>
              new Set(swaps.filter((s) => s.time > lo && s.time <= hi).map((s) => s.trader)).size;
            const n = alignDown(now, bucket);
            expect(counts[id]).toEqual({
              cur: distinct(now - length, now),
              prev: distinct(n - 2 * length, n - length),
            });
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('counts a trader once while inside the window and again when it re-enters', () => {
    const traders = new DistinctTraders(0);
    traders.see('a', 10);
    traders.see('a', 20);
    expect(traders.read(20)['5m'].cur).toBe(1);
    expect(traders.read(320)['5m'].cur).toBe(0);
    traders.see('a', 400);
    expect(traders.read(400)['5m'].cur).toBe(1);
    expect(() => traders.see('a', 399)).toThrow(RangeError);
  });

  it('reads a window before time zero as empty', () => {
    const traders = new DistinctTraders(0);
    traders.see('a', 10);
    expect(traders.read(20)['1d']).toEqual({ cur: 1, prev: 0 });
  });
});
