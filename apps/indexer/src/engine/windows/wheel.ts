import { Rollup, type Sums } from '@invictus/data';
import type { SwapEvent } from '../indexing/context.ts';

/** The sums of a swap: one swap, then the volume of each token in base units (the size of the balance change). */
const deltaOf = (swap: SwapEvent): Sums => [
  1n,
  swap.amount0 < 0n ? -swap.amount0 : swap.amount0,
  swap.amount1 < 0n ? -swap.amount1 : swap.amount1,
];

export type Windows = Readonly<{
  /** Adds the swaps of a flushed batch; returns the pools whose sums changed. */
  add(swaps: readonly SwapEvent[], nowMs: number): Set<string>;
  /** Expires every bucket due by `nowMs`, also with no events; returns the pools whose sums changed. */
  tick(nowMs: number): Set<string>;
  rollup: Rollup;
}>;

/**
 * The rolling windows of a chain's pools, kept on time by a timing wheel. `startMs` is when the wheel begins; a bucket
 * older than both windows it would fall in is ignored, so a batch replayed after a long stop adds only what is live.
 */
export function createWindows(startMs: number): Windows {
  const rollup = new Rollup(3, Math.floor(startMs / 1000));
  const seconds = (ms: number) => Math.floor(ms / 1000);
  return {
    rollup,
    add(swaps, nowMs) {
      const touched = new Set<string>();
      for (const swap of swaps)
        for (const pool of rollup.add(swap.pool, seconds(swap.event.timeMs), deltaOf(swap), seconds(nowMs)))
          touched.add(pool);
      return touched;
    },
    tick: (nowMs) => rollup.tick(seconds(nowMs)),
  };
}
