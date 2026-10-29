import { describe, expect, it } from 'vitest';
import { unitsText } from './units.ts';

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
