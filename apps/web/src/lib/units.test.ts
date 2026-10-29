import { describe, expect, it } from 'vitest';
import { tokensText, typedUnits, unitsText } from './units.ts';

describe('unitsText', () => {
  it('reads base units at the token decimals, exactly', () => {
    expect(unitsText('1500000', 6)).toBe('1.500000');
    expect(unitsText('1', 18)).toBe('0.000000000000000001');
    expect(unitsText('123456789012345678901234567890', 18)).toBe('123456789012.345678901234567890');
    expect(unitsText('42', 0)).toBe('42');
  });

  it('refuses what is not base units, so nothing wrong is ever shown', () => {
    for (const bad of ['1.5', '-1', '01', '', '1e18']) expect(() => unitsText(bad, 6)).toThrow();
  });
});

describe('typedUnits', () => {
  it('sends what was typed in base units, exactly, past what a float holds', () => {
    expect(typedUnits('1.5', 6)).toBe('1500000');
    expect(typedUnits(' 9007199254740993.000000000000000001 ', 18)).toBe('9007199254740993000000000000000001');
    expect(typedUnits('', 18)).toBe('0');
  });

  it('rejects excess precision, including trailing zeroes and tokens with no decimals', () => {
    expect(typedUnits('1.1234567', 6)).toBeNull();
    expect(typedUnits('1.0000000', 6)).toBeNull();
    expect(typedUnits('0.9', 0)).toBeNull();
    expect(typedUnits('1.000001', 6)).toBe('1000001');
    expect(typedUnits('1', 0)).toBe('1');
  });

  it('refuses anything that is not digits with one point', () => {
    for (const bad of ['-1', '1e6', '1,5', '.5', '1.', '0x10', 'NaN']) expect(typedUnits(bad, 6)).toBeNull();
  });
});

describe('tokensText', () => {
  it('writes base units short, with the symbol', () => {
    expect(tokensText('1500000', { decimals: 6, symbol: 'USDC' })).toBe('1.5000 USDC');
  });
});
