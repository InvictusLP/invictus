import { describe, expect, it } from 'vitest';
import { binPointsSchema } from './bin-points.ts';

describe('binPointsSchema', () => {
  it('accepts ascending bins with u64 amounts', () => {
    expect(
      binPointsSchema.safeParse([
        { bin: -3, x: '0', y: '18446744073709551615' },
        { bin: 2, x: '5', y: '0' },
      ]).success,
    ).toBe(true);
  });

  it.each([
    [
      'unordered bins',
      [
        { bin: 2, x: '1', y: '0' },
        { bin: 1, x: '1', y: '0' },
      ],
    ],
    [
      'a repeated bin',
      [
        { bin: 1, x: '1', y: '0' },
        { bin: 1, x: '1', y: '0' },
      ],
    ],
    ['a leading zero', [{ bin: 1, x: '01', y: '0' }]],
    ['a negative amount', [{ bin: 1, x: '-1', y: '0' }]],
    ['an unknown key', [{ bin: 1, x: '1', y: '0', z: '1' }]],
  ])('refuses %s', (_name, points) => {
    expect(binPointsSchema.safeParse(points).success).toBe(false);
  });

  it('refuses a distribution over the stored size', () => {
    const big = Array.from({ length: 4_000 }, (_, bin) => ({
      bin,
      x: '18446744073709551615',
      y: '18446744073709551615',
    }));
    expect(binPointsSchema.safeParse(big).success).toBe(false);
    expect(binPointsSchema.safeParse(big.slice(0, 1_000)).success).toBe(true);
  });
});
