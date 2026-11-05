import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { oracleSwap } from '../../../tests/oracle.ts';
import { type InitialisedTick, quoteSwap } from './quote.ts';
import { sqrtPriceToTick, tickToSqrtPrice } from './sqrt-price.ts';

type Position = { lower: number; upper: number; liquidity: bigint };

function fold(positions: readonly Position[]) {
  const nets = new Map<number, bigint>();
  for (const { lower, upper, liquidity } of positions) {
    nets.set(lower, (nets.get(lower) ?? 0n) + liquidity);
    nets.set(upper, (nets.get(upper) ?? 0n) - liquidity);
  }
  const ticks: InitialisedTick[] = [...nets]
    .map(([tick, liquidityNet]) => ({ tick, liquidityNet }))
    .sort((a, b) => a.tick - b.tick);
  return { nets, ticks };
}

const position = fc
  .tuple(
    fc.integer({ min: -200, max: 199 }),
    fc.integer({ min: 1, max: 150 }),
    fc.bigInt({ min: 10n ** 12n, max: 10n ** 22n }),
  )
  .map(([lower, width, liquidity]): Position => ({ lower, upper: Math.min(lower + width, 200), liquidity }))
  .filter((p) => p.upper > p.lower);

describe('quoteSwap', () => {
  const one = { lower: -10, upper: 10, liquidity: 10n ** 18n };
  const start = { sqrtPrice: tickToSqrtPrice(0) + 1n, tick: 0, liquidity: one.liquidity };

  it('stops at the end of the only position when the input is larger', () => {
    const { ticks } = fold([one]);
    const limit = tickToSqrtPrice(-50);
    const out = quoteSwap(start, ticks, 3000, true, 10n ** 30n, limit);
    expect(out.sqrtPrice).toBe(limit);
    expect(out.liquidity).toBe(0n);
    expect(out.amountIn).toBeLessThan(10n ** 30n);
  });

  it('gives the same price move as one step while inside a range', () => {
    const { ticks } = fold([one]);
    const out = quoteSwap(start, ticks, 3000, false, 10n ** 12n, tickToSqrtPrice(9));
    expect(out.amountIn).toBe(10n ** 12n);
    expect(out.tick).toBe(sqrtPriceToTick(out.sqrtPrice));
    expect(out.liquidity).toBe(one.liquidity);
  });

  it('refuses a zero amount, a limit on the wrong side and a limit out of range', () => {
    expect(() => quoteSwap(start, [], 3000, true, 0n, tickToSqrtPrice(-5))).toThrow(RangeError);
    expect(() => quoteSwap(start, [], 3000, true, 1n, tickToSqrtPrice(5))).toThrow(RangeError);
    expect(() => quoteSwap(start, [], 3000, false, 1n, 1n << 170n)).toThrow(RangeError);
  });

  it('matches the tick-by-tick oracle across many positions', () => {
    fc.assert(
      fc.property(
        fc.array(position, { minLength: 1, maxLength: 8 }),
        fc.integer({ min: -100, max: 100 }),
        fc.bigInt({ min: 1n, max: tickToSqrtPrice(1) - tickToSqrtPrice(0) - 1n }),
        fc.boolean(),
        fc.boolean(),
        fc.bigInt({ min: 1n, max: 10n ** 22n }),
        fc.integer({ min: 1, max: 250 }),
        fc.constantFrom(0, 500, 3000, 10_000),
        (positions, tick, offset, zeroForOne, exactIn, amount, distance, fee) => {
          const { nets, ticks } = fold(positions);
          const sqrtPrice =
            tickToSqrtPrice(tick) +
            ((tickToSqrtPrice(tick + 1) - tickToSqrtPrice(tick)) * offset) / (tickToSqrtPrice(1) - tickToSqrtPrice(0));
          fc.pre(sqrtPrice > tickToSqrtPrice(tick) && sqrtPrice < tickToSqrtPrice(tick + 1));
          const liquidity = positions
            .filter((p) => p.lower <= tick && tick < p.upper)
            .reduce((sum, p) => sum + p.liquidity, 0n);
          const state = { sqrtPrice, tick, liquidity };
          const limit = tickToSqrtPrice(zeroForOne ? tick - distance : tick + 1 + distance);
          const specified = exactIn ? amount : -amount;
          const got = quoteSwap(state, ticks, fee, zeroForOne, specified, limit);
          const { tick: oracleTickAfter, ...expected } = oracleSwap(state, nets, fee, zeroForOne, specified, limit);
          const { tick: gotTick, ...rest } = got;
          expect(rest).toEqual(expected);
          // On an exact tick boundary, the pool's tick is that tick or the one below it.
          const exact = sqrtPriceToTick(got.sqrtPrice);
          expect([exact, exact - 1]).toContain(gotTick);
          expect(oracleTickAfter).toBeGreaterThanOrEqual(exact - 1);
        },
      ),
      { numRuns: 1500 },
    );
  });
});
