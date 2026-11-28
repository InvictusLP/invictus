import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { chargeRate } from './rate.ts';

const rate = fc.bigInt({ min: 0n, max: 1_000_000_000n });

describe('chargeRate', () => {
  it('takes the schedule when the account has no override', () => {
    fc.assert(
      fc.property(rate, (schedule) => {
        expect(chargeRate(undefined, schedule)).toBe(schedule);
      }),
    );
  });

  it('charges nothing for an exempt account, whatever the schedule says', () => {
    fc.assert(
      fc.property(rate, (schedule) => {
        expect(chargeRate({ exempt: true }, schedule)).toBe(0n);
      }),
    );
  });

  it('charges the account its own rate before the schedule, above or below it', () => {
    fc.assert(
      fc.property(rate, rate, (own, schedule) => {
        expect(chargeRate({ exempt: false, rateBillionths: own }, schedule)).toBe(own);
      }),
    );
  });
});
