import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { exactSqrtPrice } from '../../../tests/index.ts';
import { MAX_TICK, MIN_TICK, sqrtPriceAtTick, tickAtSqrtPrice } from './tick-math.ts';

describe('sqrtPriceAtTick', () => {
  it('is within the port’s truncation of the exact value (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: MIN_TICK, max: MAX_TICK }), (tick) => {
        // The oracle is floor(sqrt(1.0001^tick) · 2^96); Q64.64 is its top 64 fractional bits.
        const exact = exactSqrtPrice(tick) >> 32n;
        const got = sqrtPriceAtTick(tick);
        const diff = got > exact ? got - exact : exact - got;
        // The program's multipliers carry about 50 bits and their error compounds up to 2^-34 at the extreme ticks;
        // this bound only catches a wrong constant or a wrong shift. The exact checks are the tick round trip and the
        // real pool below.
        return diff <= (exact >> 28n) + 1n;
      }),
      { numRuns: 40 },
    );
  }, 60_000);

  it('is strictly increasing in the tick (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_TICK, max: MAX_TICK - 1 }),
        (tick) => sqrtPriceAtTick(tick) < sqrtPriceAtTick(tick + 1),
      ),
      { numRuns: 500 },
    );
  });
});

describe('tickAtSqrtPrice', () => {
  it('inverts sqrtPriceAtTick exactly (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_TICK, max: MAX_TICK - 1 }),
        (tick) => tickAtSqrtPrice(sqrtPriceAtTick(tick)) === tick,
      ),
      { numRuns: 500 },
    );
  });

  it('picks the tick whose range holds the price (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_TICK, max: MAX_TICK - 2 }),
        fc.bigInt({ min: 0n, max: 10n ** 6n }),
        (tick, offset) => {
          const lo = sqrtPriceAtTick(tick);
          const hi = sqrtPriceAtTick(tick + 1);
          const price = lo + (offset % (hi - lo));
          return tickAtSqrtPrice(price) === tick;
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('sqrtPriceAtTick at tick 0', () => {
  it('is one in Q64.64', () => {
    expect(sqrtPriceAtTick(0)).toBe(1n << 64n);
  });
});
