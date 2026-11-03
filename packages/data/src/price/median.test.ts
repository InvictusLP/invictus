import { addRatios, compareRatios, createRatio } from '@invictus/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Weighted, weightedMedian } from './median.ts';

const entry = (id: string, value: bigint, weight: bigint): Weighted => ({
  id,
  value: createRatio(value, 1n),
  weight: createRatio(weight, 1n),
});

/** Naive oracle, O(n²): rank every entry by (value, id), then take the first whose weight up to it reaches half. */
function oracle(entries: readonly Weighted[]): Weighted | undefined {
  const before = (a: Weighted, b: Weighted) =>
    compareRatios(a.value, b.value) < 0 || (compareRatios(a.value, b.value) === 0 && a.id <= b.id);
  const total = entries.reduce((sum, e) => addRatios(sum, e.weight), createRatio(0n, 1n));
  const reaching = entries.filter((e) => {
    const upTo = entries.filter((o) => before(o, e)).reduce((sum, o) => addRatios(sum, o.weight), createRatio(0n, 1n));
    return compareRatios(addRatios(upTo, upTo), total) >= 0;
  });
  return reaching.find((e) => reaching.every((o) => before(e, o)));
}

describe('weightedMedian', () => {
  it('returns nothing for no entries and the only entry for one', () => {
    expect(weightedMedian([])).toBeUndefined();
    expect(weightedMedian([entry('a', 5n, 1n)])?.id).toBe('a');
  });

  it('follows weight, not count', () => {
    expect(weightedMedian([entry('a', 1n, 1n), entry('b', 2n, 1n), entry('c', 9n, 100n)])?.id).toBe('c');
  });

  it('agrees with the naive oracle on any input', () => {
    const arbitrary = fc.array(fc.record({ value: fc.bigInt(1n, 50n), weight: fc.bigInt(1n, 20n) }), {
      minLength: 1,
      maxLength: 12,
    });
    fc.assert(
      fc.property(arbitrary, (rows) => {
        const entries = rows.map((row, index) => entry(`p${index}`, row.value, row.weight));
        expect(weightedMedian(entries)?.id).toBe(oracle(entries)?.id);
      }),
    );
  });
});
