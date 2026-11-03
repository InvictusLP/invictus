import { addRatios, compareRatios, createRatio, type Ratio } from '@invictus/core';

export type Weighted = Readonly<{ id: string; value: Ratio; weight: Ratio }>;

/**
 * The weighted median: the first value, ordered by (value, id), whose cumulative weight reaches half the total.
 * Exact, so a thin entry cannot move it past its share. n entries: O(n log n) comparisons.
 */
export function weightedMedian<T extends Weighted>(entries: readonly T[]): T | undefined {
  const sorted = [...entries].sort(
    (a, b) => compareRatios(a.value, b.value) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const zero = createRatio(0n, 1n);
  const total = sorted.reduce((sum, entry) => addRatios(sum, entry.weight), zero);
  let cumulative = zero;
  for (const entry of sorted) {
    cumulative = addRatios(cumulative, entry.weight);
    if (compareRatios(addRatios(cumulative, cumulative), total) >= 0) return entry;
  }
  return undefined;
}
