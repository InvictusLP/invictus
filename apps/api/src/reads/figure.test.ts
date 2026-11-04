import { describe, expect, it } from 'vitest';
import { percentChange } from './figure.ts';

describe('percentChange', () => {
  it('is exact, to four places toward zero', () => {
    expect(percentChange('150', '100')).toBe('50.0000');
    expect(percentChange('300', '400')).toBe('-25.0000');
    expect(percentChange('2', '3')).toBe('-33.3333');
  });

  it('states nothing without a base, and keeps a measured zero', () => {
    expect(percentChange('1', '0')).toBeNull();
    expect(percentChange(null, '1')).toBeNull();
    expect(percentChange('0', '5')).toBe('-100.0000');
  });
});
