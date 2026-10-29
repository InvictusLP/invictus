import { describe, expect, it } from 'vitest';
import { sumOf } from './prices.ts';

describe('exact decimal totals', () => {
  it.each([
    { values: [], total: '0' },
    { values: ['0.1', '0.2'], total: '0.3' },
    { values: ['0.1', '0.345'], total: '0.445' },
    { values: ['9007199254740992.01', '0.02'], total: '9007199254740992.03' },
    { values: ['1.2300', '-1.23', '0'], total: '0' },
    { values: ['0.000000000000000001', '2', '-0.5'], total: '1.500000000000000001' },
    { values: ['2', '0.000000000000000001', '-0.5'], total: '1.500000000000000001' },
    { values: ['1'.repeat(79), '1'], total: `${'1'.repeat(78)}2` },
  ])('adds $values without losing decimal places', ({ values, total }) => {
    expect(sumOf(values)).toBe(total);
  });

  it.each([[null], [null, '1'], ['1', null], ['0', null, '0']])('propagates a missing value in %j', (...values) => {
    expect(sumOf(values)).toBeNull();
  });
});
