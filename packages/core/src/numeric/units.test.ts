import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount } from './amount.ts';
import { fromUnits, isUnits, toUnits } from './units.ts';

describe('base units', () => {
  it('reads an integer string beside its decimals', () => {
    const amount = fromUnits('1500000', 6);
    expect(amount.atoms).toBe(1_500_000n);
    expect(amount.decimals).toBe(6);
    expect(formatAmount(amount)).toBe('1.500000');
  });

  it('round-trips a human amount through base units', () => {
    const amount = parseAmount('0.000000000000000001', 18);
    expect(toUnits(amount)).toBe('1');
    expect(fromUnits(toUnits(amount), 18)).toEqual(amount);
  });

  it.each(['', '-1', '1.5', '01', ' 1', '1e18', '0x10', 'NaN'])('refuses %j', (text) => {
    expect(isUnits(text)).toBe(false);
    expect(() => fromUnits(text, 18)).toThrow(TypeError);
  });

  it('accepts uint256 max and refuses one more', () => {
    const max = (2n ** 256n - 1n).toString();
    expect(isUnits(max)).toBe(true);
    expect(fromUnits(max, 0).atoms).toBe(2n ** 256n - 1n);
    expect(isUnits((2n ** 256n).toString())).toBe(false);
    expect(() => fromUnits((2n ** 256n).toString(), 0)).toThrow(RangeError);
  });

  it('refuses decimals outside 0 through 36', () => {
    expect(() => fromUnits('1', 37)).toThrow(RangeError);
    expect(() => fromUnits('1', -1)).toThrow(RangeError);
    expect(() => fromUnits('1', 1.5)).toThrow(RangeError);
  });
});
