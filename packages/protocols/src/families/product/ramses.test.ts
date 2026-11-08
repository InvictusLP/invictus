import { describe, expect, it } from 'vitest';
import { ramsesSwaps } from '../../../tests/ramses-v2-logs.ts';
import { ramsesAmountOut } from './ramses.ts';

const quoteOf = ({ stable, decimals0, decimals1, feePpm, before, swap }: (typeof ramsesSwaps)[number]) => {
  const in0 = BigInt(swap.args.amount0In ?? 0) > 0n;
  const [reserveIn, reserveOut] = in0
    ? [before.args.reserve0, before.args.reserve1]
    : [before.args.reserve1, before.args.reserve0];
  return ramsesAmountOut(BigInt(in0 ? (swap.args.amount0In ?? 0) : (swap.args.amount1In ?? 0)), {
    stable,
    tokenInIsToken0: in0,
    reserveIn: BigInt(reserveIn),
    reserveOut: BigInt(reserveOut),
    decimalsIn: in0 ? decimals0 : decimals1,
    decimalsOut: in0 ? decimals1 : decimals0,
    feePpm: BigInt(feePpm),
  });
};

describe('ramsesAmountOut on real swaps', () => {
  it.each(
    ramsesSwaps.map(
      (recorded) => [`${recorded.stable ? 'stable' : 'volatile'} ${recorded.swap.log.blockNumber}`, recorded] as const,
    ),
  )('pays what the pair paid, to the wei: %s', (_name, recorded) => {
    const { swap } = recorded;
    const in0 = BigInt(swap.args.amount0In ?? 0) > 0n;
    expect(quoteOf(recorded)).toBe(BigInt(in0 ? (swap.args.amount1Out ?? 0) : (swap.args.amount0Out ?? 0)));
  });

  it('covers both curves, both token orders and fees that are not whole basis points', () => {
    expect(new Set(ramsesSwaps.map((recorded) => recorded.stable))).toEqual(new Set([true, false]));
    expect(new Set(ramsesSwaps.map((recorded) => BigInt(recorded.swap.args.amount0In ?? 0) > 0n))).toEqual(
      new Set([true, false]),
    );
    expect(ramsesSwaps.some((recorded) => BigInt(recorded.feePpm) % 100n !== 0n)).toBe(true);
  });
});

describe('ramsesAmountOut', () => {
  const pair = {
    stable: false,
    tokenInIsToken0: true,
    reserveIn: 5n * 10n ** 18n,
    reserveOut: 9n * 10n ** 12n,
    decimalsIn: 18,
    decimalsOut: 12,
    feePpm: 3_000n,
  };

  it('on a volatile pair is the constant-product output after the fee, one unit short', () => {
    const input = 123_456_789n;
    const net = input - (input * 3_000n) / 1_000_000n;
    expect(ramsesAmountOut(input, pair)).toBe((net * pair.reserveOut) / (pair.reserveIn + net) - 1n);
  });

  it('on a stable pair pays near par at balance and less as the trade grows', () => {
    const balanced = {
      ...pair,
      stable: true,
      reserveIn: 10n ** 12n,
      reserveOut: 10n ** 12n,
      decimalsIn: 6,
      decimalsOut: 6,
    };
    const small = ramsesAmountOut(1_000n * 10n ** 6n, balanced);
    expect(small).toBeLessThanOrEqual(1_000n * 10n ** 6n);
    expect(small).toBeGreaterThan(996n * 10n ** 6n);
    expect(ramsesAmountOut(300_000n * 10n ** 6n, balanced)).toBeLessThan(300_000n * 10n ** 6n);
  });

  it('rejects inputs the pair would revert on', () => {
    expect(() => ramsesAmountOut(0n, pair)).toThrow(RangeError);
    expect(() => ramsesAmountOut(1n, { ...pair, reserveOut: 0n })).toThrow(RangeError);
    expect(() => ramsesAmountOut(1n, { ...pair, feePpm: 1_000_000n })).toThrow(RangeError);
    expect(() => ramsesAmountOut(1n, { ...pair, decimalsIn: 40, stable: true })).toThrow(RangeError);
  });
});
