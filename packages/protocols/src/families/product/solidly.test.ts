import { describe, expect, it } from 'vitest';
import { aerodromeSwaps } from '../../../tests/aerodrome-logs.ts';
import { solidlyAmountOut } from './solidly.ts';

const pool = {
  stable: true,
  tokenInIsToken0: true,
  reserveIn: 1_000_000n * 10n ** 6n,
  reserveOut: 1_000_000n * 10n ** 6n,
  decimalsIn: 6,
  decimalsOut: 6,
  feeBps: 5n,
};

describe('solidlyAmountOut on real swaps', () => {
  it.each(
    aerodromeSwaps.map(
      (recorded) => [`${recorded.stable ? 'stable' : 'volatile'} ${recorded.swap.log.blockNumber}`, recorded] as const,
    ),
  )('pays what the pool paid, to the wei: %s', (_name, { stable, decimals0, decimals1, feeBps, before, swap }) => {
    const in0 = BigInt(swap.args.amount0In ?? 0) > 0n;
    const [reserveIn, reserveOut] = in0
      ? [before.args.reserve0, before.args.reserve1]
      : [before.args.reserve1, before.args.reserve0];
    const out = solidlyAmountOut(BigInt(in0 ? (swap.args.amount0In ?? 0) : (swap.args.amount1In ?? 0)), {
      stable,
      tokenInIsToken0: in0,
      reserveIn: BigInt(reserveIn),
      reserveOut: BigInt(reserveOut),
      decimalsIn: in0 ? decimals0 : decimals1,
      decimalsOut: in0 ? decimals1 : decimals0,
      feeBps: BigInt(feeBps),
    });
    expect(out).toBe(BigInt(in0 ? (swap.args.amount1Out ?? 0) : (swap.args.amount0Out ?? 0)));
  });

  it('covers both curves and both token orders', () => {
    expect(new Set(aerodromeSwaps.map((recorded) => recorded.stable))).toEqual(new Set([true, false]));
    expect(new Set(aerodromeSwaps.map((recorded) => BigInt(recorded.swap.args.amount0In ?? 0) > 0n))).toEqual(
      new Set([true, false]),
    );
  });
});

describe('solidlyAmountOut', () => {
  it('on a volatile pool is the constant-product output after the fee, rounded down', () => {
    const input = 123_456_789n;
    const net = input - (input * 30n) / 10_000n;
    const out = solidlyAmountOut(input, {
      ...pool,
      stable: false,
      reserveIn: 5n * 10n ** 18n,
      reserveOut: 9n * 10n ** 12n,
      feeBps: 30n,
    });
    expect(out).toBe((net * 9n * 10n ** 12n) / (5n * 10n ** 18n + net));
  });

  it('on a stable pool pays close to par near balance and less as the trade grows', () => {
    const small = solidlyAmountOut(1_000n * 10n ** 6n, pool);
    const large = solidlyAmountOut(300_000n * 10n ** 6n, pool);
    expect(small).toBeLessThanOrEqual(1_000n * 10n ** 6n);
    expect(small).toBeGreaterThan(999n * 10n ** 6n);
    expect(large * 1000n).toBeLessThan(300_000n * 10n ** 6n * 1000n);
    expect(large).toBeGreaterThan(solidlyAmountOut(299_999n * 10n ** 6n, pool));
  });

  it('keeps a stable trade the same up to rounding when a token is counted in other decimals', () => {
    const six = solidlyAmountOut(5_000n * 10n ** 6n, pool);
    const eighteen = solidlyAmountOut(5_000n * 10n ** 18n, {
      ...pool,
      reserveIn: 1_000_000n * 10n ** 18n,
      reserveOut: 1_000_000n * 10n ** 18n,
      decimalsIn: 18,
      decimalsOut: 18,
    });
    expect(eighteen / 10n ** 12n - six).toBeLessThanOrEqual(1n);
    expect(six - eighteen / 10n ** 12n).toBeLessThanOrEqual(1n);
  });

  it('uses the pool invariant rounding order at 18-decimal precision', () => {
    expect(
      solidlyAmountOut(1_000_000_000_000_000n, {
        ...pool,
        reserveIn: 1_000_000_003_950_617_248n,
        reserveOut: 2_000_000_031_604_938_272n,
        decimalsIn: 18,
        decimalsOut: 18,
      }),
    ).toBe(1_076_139_458_063_994n);
  });

  it('continues past a zero Newton step when the adjacent reserve still satisfies the invariant', () => {
    expect(
      solidlyAmountOut(1n, {
        ...pool,
        reserveIn: 10_000_000_003_192_430_238n,
        reserveOut: 10_000_000_003_805_390_720n,
        decimalsIn: 18,
        decimalsOut: 18,
      }),
    ).toBe(1n);
  });

  it('refuses an amount, reserve, fee or decimals that is not valid', () => {
    expect(() => solidlyAmountOut(0n, pool)).toThrow(RangeError);
    expect(() => solidlyAmountOut(1n, { ...pool, reserveOut: 0n })).toThrow(RangeError);
    expect(() => solidlyAmountOut(1n, { ...pool, feeBps: 10_000n })).toThrow(RangeError);
    expect(() => solidlyAmountOut(1n, { ...pool, decimalsIn: 40 })).toThrow(RangeError);
  });
});
