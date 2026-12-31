import type { TokenRef } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import { reserveOf, reserveSplit } from './reserves';

const token: TokenRef = { chain: 'robinhood', name: 'Test', symbol: 'TEST', address: null, logo: null, decimals: 0 };
const exact = (value: string) => ({ status: 'exact' as const, value, observedAt: 100 });

describe('reserve arithmetic', () => {
  it('retains every digit at each supported scale, including the smallest unit and uint256 maximum', () => {
    for (let decimals = 0; decimals <= 36; decimals++) {
      const scale = 10n ** BigInt(decimals);
      for (const raw of [0n, 1n, scale, 2n ** 256n - 1n]) {
        const fraction = (raw % scale).toString().padStart(decimals, '0');
        const expected = `${raw / scale}${decimals ? `.${fraction}` : ''}`;
        const result = reserveOf({ ...token, decimals }, exact(String(raw)), exact('1'));
        expect(result.amount).toEqual(exact(expected));
        expect(result.worth).toBe(expected);
      }
    }
  });

  it('rounds a split once, using unrounded values on either side of a half percent', () => {
    expect(reserveSplit('100.999999999999999999', '99')).toMatchObject({ base: '50%', quote: '50%' });
    expect(reserveSplit('101', '99')).toMatchObject({ base: '51%', quote: '49%' });
    expect(reserveSplit('0.00000001', '100')).toMatchObject({ base: '<1%', quote: '>99%' });
    expect(reserveSplit('100', '0.00000001')).toMatchObject({ base: '>99%', quote: '<1%' });
  });
});
