import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatUnits, parseUnits } from './units.ts';

const decimals = fc.integer({ min: 0, max: 36 });
const amount = fc.bigInt({ min: -(10n ** 60n), max: 10n ** 60n });

describe('units (ADR-0024: exact or not at all)', () => {
  it('round-trips every amount through its decimal string', () => {
    fc.assert(fc.property(amount, decimals, (value, d) => parseUnits(formatUnits(value, d), d) === value));
  });

  it('reads token amounts the way a user types them', () => {
    expect(parseUnits('1.5', 6)).toBe(1_500_000n);
    expect(parseUnits('0.000001', 6)).toBe(1n);
    expect(parseUnits('-2', 18)).toBe(-(2n * 10n ** 18n));
    expect(parseUnits('7', 0)).toBe(7n);
  });

  it('never rounds: more fraction digits than the token has is an error', () => {
    expect(() => parseUnits('0.0000001', 6)).toThrow(RangeError);
  });

  it('refuses anything that is not a plain decimal number', () => {
    for (const text of ['', '1e18', '.5', '1.', '+1', '1,5', ' 1', '0x10', 'NaN']) {
      expect(() => parseUnits(text, 18), text).toThrow(SyntaxError);
    }
  });

  it('formats without trailing zeros and keeps values above 2^53 exact', () => {
    expect(formatUnits(1_500_000n, 6)).toBe('1.5');
    expect(formatUnits(1_000_000n, 6)).toBe('1');
    expect(formatUnits(1n, 18)).toBe('0.000000000000000001');
    expect(formatUnits(-25n, 1)).toBe('-2.5');
    expect(formatUnits(0n, 6)).toBe('0');
    expect(formatUnits(2n ** 64n + 1n, 0)).toBe('18446744073709551617');
  });

  it('rejects impossible decimals', () => {
    for (const d of [-1, 1.5, 256, Number.NaN]) {
      expect(() => formatUnits(1n, d)).toThrow(RangeError);
      expect(() => parseUnits('1', d)).toThrow(RangeError);
    }
  });
});
