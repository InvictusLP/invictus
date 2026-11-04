import { alignDown, WINDOW_IDS, WINDOWS } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import { swapAt } from '../../../tests/integration/fixtures.ts';
import { createRng } from '../../../tests/sim/rng.ts';
import { createWindows } from './wheel.ts';

const POOL = '0xa1';
const T0 = 1_800_000_000;

describe('windows', () => {
  it('sums swaps and volumes by absolute size, and expires them from the 5 m window without events', () => {
    const windows = createWindows(T0 * 1000);
    const touched = windows.add([swapAt(POOL, T0 + 5, 1, 1n, 10n), swapAt(POOL, T0 + 7, 2, 1n, -4n)], (T0 + 8) * 1000);
    expect([...touched]).toEqual([POOL]);
    expect(windows.rollup.read(POOL, '5m').cur).toEqual([2n, 14n, 42n]);
    expect([...windows.tick((T0 + 200) * 1000)]).toEqual([]);
    expect([...windows.tick((T0 + 360) * 1000)]).toEqual([POOL]);
    expect(windows.rollup.read(POOL, '5m')).toEqual({ cur: [0n, 0n, 0n], prev: [2n, 14n, 42n] });
  });

  it('equals a direct sum over the raw swaps for any swap times and any later clock, in every window', () => {
    const rng = createRng(7);
    for (let run = 0; run < 100; run++) {
      const start = T0 + 2 * 86_400;
      const later = rng.int(3 * 86_400);
      const times = Array.from({ length: 1 + rng.int(30) }, () => start - rng.int(2 * 86_400));
      const windows = createWindows(start * 1000);
      windows.add(
        times.map((time, i) => swapAt(POOL, time, i + 1, 1n, 3n)),
        start * 1000,
      );
      const now = start + later;
      windows.tick(now * 1000);
      for (const id of WINDOW_IDS) {
        const { length, bucket } = WINDOWS[id];
        const n = alignDown(now, bucket);
        const swaps = (from: number, to: number) =>
          BigInt(times.filter((time) => alignDown(time, bucket) > from && alignDown(time, bucket) <= to).length);
        const sums = windows.rollup.read(POOL, id);
        expect(sums.cur[0] ?? 0n).toBe(swaps(n - length, n));
        expect(sums.prev[0] ?? 0n).toBe(swaps(n - 2 * length, n - length));
      }
    }
  });
});
