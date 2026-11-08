import { describe, expect, it } from 'vitest';
import { unpackAmounts } from './amounts.ts';

describe('unpackAmounts', () => {
  it('reads the first amount from the low 128 bits and the second from the high 128 bits', () => {
    expect(unpackAmounts(`0x${'0'.repeat(31)}2${'0'.repeat(31)}1`)).toEqual({ amount0: 1n, amount1: 2n });
    const max = (1n << 128n) - 1n;
    expect(unpackAmounts(`0x${'f'.repeat(64)}`)).toEqual({ amount0: max, amount1: max });
  });

  it('refuses a word that is not 32 bytes of hex', () => {
    expect(() => unpackAmounts('0x01')).toThrow(TypeError);
    expect(() => unpackAmounts(`0x${'g'.repeat(64)}` as `0x${string}`)).toThrow(TypeError);
  });
});
