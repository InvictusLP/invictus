import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { exactSqrtPrice, oracleTick } from '../../../tests/oracle.ts';
import { MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK, sqrtPriceToTick, tickToSqrtPrice } from './sqrt-price.ts';

const tick = fc.integer({ min: MIN_TICK, max: MAX_TICK - 1 });
const sqrtPrice = fc.bigInt({ min: MIN_SQRT_PRICE, max: MAX_SQRT_PRICE - 1n });

describe('tick bounds', () => {
  it('maps the extreme ticks to the extreme sqrt prices', () => {
    expect(tickToSqrtPrice(MIN_TICK)).toBe(MIN_SQRT_PRICE);
    expect(tickToSqrtPrice(MAX_TICK)).toBe(MAX_SQRT_PRICE);
    expect(tickToSqrtPrice(0)).toBe(1n << 96n);
    expect(sqrtPriceToTick(MIN_SQRT_PRICE)).toBe(MIN_TICK);
    expect(sqrtPriceToTick(MAX_SQRT_PRICE - 1n)).toBe(MAX_TICK - 1);
  });

  it('refuses a tick or sqrt price outside the range', () => {
    expect(() => tickToSqrtPrice(MAX_TICK + 1)).toThrow(RangeError);
    expect(() => tickToSqrtPrice(MIN_TICK - 1)).toThrow(RangeError);
    expect(() => tickToSqrtPrice(1.5)).toThrow(RangeError);
    expect(() => sqrtPriceToTick(MIN_SQRT_PRICE - 1n)).toThrow(RangeError);
    expect(() => sqrtPriceToTick(MAX_SQRT_PRICE)).toThrow(RangeError);
  });
});

describe('recorded pool states', () => {
  it.each([
    { tick: -198512, sqrtPrice: 3876726409386208396353915n },
    { tick: 130767, sqrtPrice: 54741258310371257975624495854313n },
  ])('keeps the pool tick $tick between its neighbours', (state) => {
    expect(sqrtPriceToTick(state.sqrtPrice)).toBe(state.tick);
    expect(tickToSqrtPrice(state.tick)).toBeLessThanOrEqual(state.sqrtPrice);
    expect(tickToSqrtPrice(state.tick + 1)).toBeGreaterThan(state.sqrtPrice);
  });
});

describe('properties', () => {
  it('tick to sqrt price and back is the same tick over the full range', () => {
    fc.assert(
      fc.property(tick, (t) => sqrtPriceToTick(tickToSqrtPrice(t)) === t),
      { numRuns: 2000 },
    );
  });

  it('sqrt price to tick and back stays within one tick', () => {
    fc.assert(
      fc.property(sqrtPrice, (p) => {
        const t = sqrtPriceToTick(p);
        return tickToSqrtPrice(t) <= p && (t === MAX_TICK || p < tickToSqrtPrice(t + 1));
      }),
      { numRuns: 2000 },
    );
  });

  it('sqrt price to tick equals the bisection oracle', () => {
    fc.assert(
      fc.property(sqrtPrice, (p) => sqrtPriceToTick(p) === oracleTick(p)),
      { numRuns: 500 },
    );
  });

  // A positive tick inverts a Q128.128 ratio that keeps few significant bits near MAX_TICK, so its error is larger.
  it('tick to sqrt price stays within the port error of the exact value', () => {
    const near = fc.integer({ min: -60000, max: 60000 });
    const far = fc.constantFrom(MIN_TICK, MAX_TICK, MIN_TICK + 1, MAX_TICK - 1, 400000, -400000, 887271);
    fc.assert(
      fc.property(fc.oneof(near, far), (t) => {
        const exact = exactSqrtPrice(t);
        const difference = tickToSqrtPrice(t) - exact;
        return difference >= 0n && difference <= 1n + (exact >> (t > 0 ? 60n : 100n));
      }),
      { numRuns: 40 },
    );
  }, 120_000);
});
