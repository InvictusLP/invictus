import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { uniswapV2Swaps } from '../../../tests/uniswap-v2-logs.ts';
import { amountIn, amountOut, reserveLiquidity, reservePrice } from './swap.ts';

const V2_FEE = 3_000_000n;

// The library's own formulas, written out with its 997 and 1000.
const libraryOut = (input: bigint, reserveIn: bigint, reserveOut: bigint) => {
  const withFee = input * 997n;
  return (withFee * reserveOut) / (reserveIn * 1000n + withFee);
};
const libraryIn = (out: bigint, reserveIn: bigint, reserveOut: bigint) =>
  (reserveIn * out * 1000n) / ((reserveOut - out) * 997n) + 1n;

describe('amountOut and amountIn', () => {
  it('give the values of the library tests (getAmountOut(2, 100, 100) is 1, getAmountIn(1, 100, 100) is 2)', () => {
    expect(amountOut(2n, 100n, 100n, V2_FEE)).toBe(1n);
    expect(amountIn(1n, 100n, 100n, V2_FEE)).toBe(2n);
  });

  it('pay what real pairs paid, to the wei, for the reserves before each swap', () => {
    for (const { before, swap } of uniswapV2Swaps) {
      const reserves = [BigInt(before.args.reserve0), BigInt(before.args.reserve1)] as const;
      const args = Object.fromEntries(Object.entries(swap.args).map(([key, value]) => [key, value]));
      const [in0, in1] = [BigInt(args.amount0In as string), BigInt(args.amount1In as string)];
      const [out0, out1] = [BigInt(args.amount0Out as string), BigInt(args.amount1Out as string)];
      if (in0 > 0n) expect(amountOut(in0, reserves[0], reserves[1], V2_FEE)).toBe(out1);
      else expect(amountOut(in1, reserves[1], reserves[0], V2_FEE)).toBe(out0);
    }
  });

  const reserve = fc.bigInt({ min: 1_000n, max: 2n ** 112n - 1n });
  it('equal the library formulas on random inputs, and never lower the pool product', () => {
    fc.assert(
      fc.property(reserve, reserve, fc.bigInt({ min: 1n, max: 2n ** 100n }), (reserveIn, reserveOut, input) => {
        const out = amountOut(input, reserveIn, reserveOut, V2_FEE);
        expect(out).toBe(libraryOut(input, reserveIn, reserveOut));
        expect(out).toBeLessThan(reserveOut);
        const kept = input * 997n;
        // The product after the swap, the fee left in the pool, is at least the product before.
        expect((reserveIn * 1000n + kept) * (reserveOut - out)).toBeGreaterThanOrEqual(reserveIn * 1000n * reserveOut);
        if (out > 0n) {
          expect(amountIn(out, reserveIn, reserveOut, V2_FEE)).toBe(libraryIn(out, reserveIn, reserveOut));
          // What the input of `amountIn` pays out is at least what was asked.
          expect(
            amountOut(amountIn(out, reserveIn, reserveOut, V2_FEE), reserveIn, reserveOut, V2_FEE),
          ).toBeGreaterThanOrEqual(out);
        }
      }),
    );
  });

  it('refuses what a pair would revert', () => {
    expect(() => amountOut(0n, 100n, 100n, V2_FEE)).toThrow(RangeError);
    expect(() => amountOut(1n, 0n, 100n, V2_FEE)).toThrow(RangeError);
    expect(() => amountOut(1n, 100n, 0n, V2_FEE)).toThrow(RangeError);
    expect(() => amountIn(100n, 100n, 100n, V2_FEE)).toThrow(RangeError);
    expect(() => amountOut(1n, 100n, 100n, 1_000_000_000n)).toThrow(RangeError);
    expect(() => amountOut(1n, 100n, 100n, -1n)).toThrow(RangeError);
  });

  it('takes any fee in parts per billion, as a pool whose fee is not 0.3% needs', () => {
    expect(amountOut(1_000_000n, 10n ** 12n, 10n ** 12n, 0n)).toBe(999_999n);
    expect(amountOut(1_000_000n, 10n ** 12n, 10n ** 12n, 10_000_000n)).toBeLessThan(
      amountOut(1_000_000n, 10n ** 12n, 10n ** 12n, 0n),
    );
  });
});

describe('reservePrice', () => {
  it('is whole token1 per whole token0, exact, with both decimals applied', () => {
    // 2 000 USDC (6 decimals) against 1 WETH (18): 2000 per token0 when token0 is WETH.
    const price = reservePrice(10n ** 18n, 2_000n * 10n ** 6n, 18, 6);
    expect([price.numerator, price.denominator]).toEqual([2_000n, 1n]);
    expect(() => reservePrice(0n, 1n, 18, 6)).toThrow(RangeError);
    expect(() => reservePrice(1n, 1n, -1, 6)).toThrow(RangeError);
  });
});

describe('reserveLiquidity', () => {
  it('is the greatest integer whose square does not exceed the product of the reserves', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 2n ** 112n }), fc.bigInt({ min: 1n, max: 2n ** 112n }), (a, b) => {
        const liquidity = reserveLiquidity(a, b);
        expect(liquidity * liquidity).toBeLessThanOrEqual(a * b);
        expect((liquidity + 1n) * (liquidity + 1n)).toBeGreaterThan(a * b);
      }),
    );
  });

  it('refuses an empty reserve', () => {
    expect(() => reserveLiquidity(0n, 5n)).toThrow(RangeError);
    expect(() => reserveLiquidity(5n, 0n)).toThrow(RangeError);
  });
});
