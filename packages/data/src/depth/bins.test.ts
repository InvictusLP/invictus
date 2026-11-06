import { amount0Delta, amount1Delta, tickToSqrtPrice } from '@invictus/protocols';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { tickDepthBins } from './bins.ts';
import { type DepthChange, EMPTY_TICK_DEPTH, foldTickDepth } from './ticks.ts';

const pointsOf = (changes: readonly DepthChange[]) => {
  const depth = foldTickDepth(EMPTY_TICK_DEPTH, changes);
  if (depth.state !== 'exact') throw new Error('unavailable');
  return depth.points;
};

describe('tickDepthBins', () => {
  it('splits one position at the price: token1 below, token0 above, both in the price bin', () => {
    const points = pointsOf([{ tickLower: -20, tickUpper: 20, liquidityDelta: 10n ** 18n }]);
    const sqrtPrice = tickToSqrtPrice(5) + 1000n;
    const { bins, active } = tickDepthBins(points, { sqrtPrice, tick: 5 }, 10, 3);
    expect(bins.map((bin) => [bin.tickLower, bin.tickUpper])).toEqual([
      [-30, -20],
      [-20, -10],
      [-10, 0],
      [0, 10],
      [10, 20],
      [20, 30],
      [30, 40],
    ]);
    expect(active).toBe(3);
    expect(bins.map((bin) => bin.amount0 > 0n)).toEqual([false, false, false, true, true, false, false]);
    expect(bins.map((bin) => bin.amount1 > 0n)).toEqual([false, true, true, true, false, false, false]);
  });

  it('is empty without liquidity and cuts at the end of the tick range', () => {
    const { bins } = tickDepthBins([], { sqrtPrice: tickToSqrtPrice(887_270), tick: 887_270 }, 100, 5);
    expect(bins.at(-1)?.tickUpper).toBe(887_272);
    expect(bins.every((bin) => bin.amount0 === 0n && bin.amount1 === 0n)).toBe(true);
  });

  it('refuses a bin of no ticks', () => {
    expect(() => tickDepthBins([], { sqrtPrice: tickToSqrtPrice(0), tick: 0 }, 0, 1)).toThrow(RangeError);
  });

  it('matches a tick-by-tick sum within one base unit per tick', () => {
    const change = fc
      .tuple(
        fc.integer({ min: -120, max: 119 }),
        fc.integer({ min: 1, max: 60 }),
        fc.bigInt({ min: 1n, max: 10n ** 24n }),
      )
      .map(
        ([tickLower, width, liquidityDelta]): DepthChange => ({
          tickLower,
          tickUpper: tickLower + width,
          liquidityDelta,
        }),
      );
    fc.assert(
      fc.property(
        fc.array(change, { maxLength: 12 }),
        fc.integer({ min: -100, max: 100 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 25 }),
        (changes, tick, offset, binTicks) => {
          const sqrtPrice = tickToSqrtPrice(tick) + BigInt(offset);
          const { bins } = tickDepthBins(pointsOf(changes), { sqrtPrice, tick }, binTicks, 6);
          for (const bin of bins) {
            let amount0 = 0n;
            let amount1 = 0n;
            for (let t = bin.tickLower; t < bin.tickUpper; t += 1) {
              const liquidity = changes.reduce(
                (sum, c) => (c.tickLower <= t && t < c.tickUpper ? sum + c.liquidityDelta : sum),
                0n,
              );
              const [low, high] = [tickToSqrtPrice(t), tickToSqrtPrice(t + 1)];
              if (liquidity === 0n) continue;
              if (sqrtPrice >= high) amount1 += amount1Delta(low, high, liquidity, false);
              else if (sqrtPrice <= low) amount0 += amount0Delta(low, high, liquidity, false);
              else {
                amount1 += amount1Delta(low, sqrtPrice, liquidity, false);
                amount0 += amount0Delta(sqrtPrice, high, liquidity, false);
              }
            }
            const slack = BigInt(2 * (bin.tickUpper - bin.tickLower + changes.length * 2));
            expect(bin.amount0 >= amount0 - slack && bin.amount0 <= amount0 + slack).toBe(true);
            expect(bin.amount1 >= amount1 - slack && bin.amount1 <= amount1 + slack).toBe(true);
          }
        },
      ),
    );
  });
});
