import { describe, expect, it } from 'vitest';
import {
  addAmounts,
  createAmount,
  formatAmount,
  multiplyAmount,
  parseAmount,
  rescaleAmount,
  subtractAmounts,
} from './amount.ts';
import { isDecimal } from './decimal.ts';
import { createRatio } from './ratio.ts';

describe('amount', () => {
  it('parses and formats exactly, padding to the decimals', () => {
    expect(formatAmount(parseAmount('12.5', 6))).toBe('12.500000');
    expect(formatAmount(parseAmount('7', 0))).toBe('7');
  });

  it('refuses a negative amount, a float and excess precision', () => {
    expect(() => createAmount(-1n, 6)).toThrow(RangeError);
    expect(() => createAmount(1 as unknown as bigint, 6)).toThrow(TypeError);
    expect(() => parseAmount('1.1234567', 6)).toThrow(RangeError);
    expect(() => parseAmount('-1', 6)).toThrow(TypeError);
  });

  it('adds and subtracts only at the same decimals', () => {
    const a = parseAmount('1.5', 6);
    const b = parseAmount('0.5', 6);
    expect(formatAmount(addAmounts(a, b))).toBe('2.000000');
    expect(formatAmount(subtractAmounts(a, b))).toBe('1.000000');
    expect(() => addAmounts(a, parseAmount('1', 18))).toThrow(RangeError);
    expect(() => subtractAmounts(b, a)).toThrow(RangeError);
  });

  it('multiplies and rescales with the rounding named', () => {
    const third = createRatio(1n, 3n);
    const one = parseAmount('1', 0);
    expect(multiplyAmount(createAmount(10n, 0), third, 'floor').atoms).toBe(3n);
    expect(multiplyAmount(createAmount(10n, 0), third, 'ceil').atoms).toBe(4n);
    expect(rescaleAmount(parseAmount('1.999999', 6), 2, 'floor').atoms).toBe(199n);
    expect(rescaleAmount(one, 18, 'floor').atoms).toBe(10n ** 18n);
  });
});

describe('decimal text', () => {
  it.each(['0', '-1.25', '123456789.000000001'])('accepts %j', (text) => expect(isDecimal(text)).toBe(true));
  it.each(['', '1.', '.5', '1e3', '+1', ' 1', 'NaN'])('refuses %j', (text) => expect(isDecimal(text)).toBe(false));
});
