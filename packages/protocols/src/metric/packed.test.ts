import { describe, expect, it } from 'vitest';
import { unpackInt128Pair, unpackSwapDetails, unpackUint128Pair } from './packed.ts';

const hex = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;

describe('packed words', () => {
  it('unpackUint128Pair reads the high half from the top 128 bits and the low half from the bottom', () => {
    expect(unpackUint128Pair(hex((7n << 128n) | 9n))).toEqual({ high: 7n, low: 9n });
    expect(unpackUint128Pair(hex((1n << 256n) - 1n))).toEqual({ high: (1n << 128n) - 1n, low: (1n << 128n) - 1n });
  });

  it('unpackInt128Pair reads signed halves, a negative low half not touching the high one', () => {
    const minusOne = (1n << 128n) - 1n;
    expect(unpackInt128Pair(hex((5n << 128n) | minusOne))).toEqual({ high: 5n, low: -1n });
    expect(unpackInt128Pair(hex((minusOne << 128n) | 5n))).toEqual({ high: -1n, low: 5n });
  });

  it('unpackSwapDetails reads the position, the signed bin index and the exact-input flag', () => {
    const binIdx = (1n << 16n) - 3n;
    expect(unpackSwapDetails(hex((1n << 120n) | (binIdx << 104n) | 12345n))).toEqual({
      posInBin: 12345n,
      binIdx: -3,
      exactInput: true,
    });
    expect(unpackSwapDetails(hex(7n << 104n))).toEqual({ posInBin: 0n, binIdx: 7, exactInput: false });
  });

  it('refuses a word that is not 32 bytes, and swap details with unused bits set', () => {
    expect(() => unpackUint128Pair('0x01')).toThrow(TypeError);
    expect(() => unpackSwapDetails(hex(1n << 121n))).toThrow(RangeError);
  });
});
