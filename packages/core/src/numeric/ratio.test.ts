import { describe, expect, it } from 'vitest';
import {
  addRatios,
  compareRatios,
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
  subtractRatios,
} from './ratio.ts';
import { divideRounded } from './rounding.ts';

describe('ratio', () => {
  it('reduces and keeps the sign on the numerator', () => {
    expect(createRatio(2n, -4n)).toEqual({ numerator: -1n, denominator: 2n });
    expect(() => createRatio(1n, 0n)).toThrow(RangeError);
  });

  it('does exact arithmetic', () => {
    const half = parseRatio('0.5');
    const third = createRatio(1n, 3n);
    expect(addRatios(half, third)).toEqual(createRatio(5n, 6n));
    expect(subtractRatios(half, third)).toEqual(createRatio(1n, 6n));
    expect(multiplyRatios(half, third)).toEqual(createRatio(1n, 6n));
    expect(divideRatios(half, third)).toEqual(createRatio(3n, 2n));
    expect(compareRatios(half, third)).toBe(1);
    expect(formatRatio(third, 4, 'floor')).toBe('0.3333');
    expect(formatRatio(third, 4, 'ceil')).toBe('0.3334');
  });
});

describe('divideRounded', () => {
  it.each([
    ['floor', -2n],
    ['ceil', -1n],
    ['toward-zero', -1n],
    ['away-from-zero', -2n],
  ] as const)('rounds -3/2 %s', (rounding, expected) => {
    expect(divideRounded(-3n, 2n, rounding)).toBe(expected);
  });

  it('demands a rounding direction', () => {
    expect(() => divideRounded(1n, 2n, 'nearest' as never)).toThrow(TypeError);
  });
});
