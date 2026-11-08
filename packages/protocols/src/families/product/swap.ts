import { createRatio, type Ratio } from '@invictus/core';
import { integerSquareRoot } from '../tick/price.ts';

const PPB = 1_000_000_000n;

const positive = (value: bigint, what: string): void => {
  if (typeof value !== 'bigint' || value <= 0n) throw new RangeError(`${what} must be positive`);
};

/**
 * What a constant-product pool pays out for `amountIn`, as the pair contract computes it (`getAmountOut` of Uniswap
 * v2's library): the fee is taken off the input, then `out = in·(1−fee)·reserveOut / (reserveIn + in·(1−fee))`, rounded
 * down. `feePpb` is the fee in parts per billion (a v2 pair's 0.3% is 3 000 000). Exact `bigint`, O(1).
 */
export function amountOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feePpb: bigint): bigint {
  positive(amountIn, 'The amount in');
  positive(reserveIn, 'The reserve in');
  positive(reserveOut, 'The reserve out');
  if (feePpb < 0n || feePpb >= PPB) throw new RangeError('The fee must be at least 0 and below 1');
  const kept = amountIn * (PPB - feePpb);
  return (kept * reserveOut) / (reserveIn * PPB + kept);
}

/**
 * What a constant-product pool must be given to pay out `out` (`getAmountIn` of the library): rounded up, so the pool's
 * product never falls. The pool cannot pay out all of its reserve.
 */
export function amountIn(out: bigint, reserveIn: bigint, reserveOut: bigint, feePpb: bigint): bigint {
  positive(out, 'The amount out');
  positive(reserveIn, 'The reserve in');
  positive(reserveOut, 'The reserve out');
  if (feePpb < 0n || feePpb >= PPB) throw new RangeError('The fee must be at least 0 and below 1');
  if (out >= reserveOut) throw new RangeError('The pool cannot pay out its whole reserve');
  return (reserveIn * out * PPB) / ((reserveOut - out) * (PPB - feePpb)) + 1n;
}

/** The pool's price: whole token1 per whole token0 at its reserves, exact, with both decimals applied. */
export function reservePrice(reserve0: bigint, reserve1: bigint, decimals0: number, decimals1: number): Ratio {
  positive(reserve0, 'The reserve of token0');
  positive(reserve1, 'The reserve of token1');
  for (const decimals of [decimals0, decimals1])
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new RangeError('Invalid token decimals');
  return createRatio(reserve1 * 10n ** BigInt(decimals0), reserve0 * 10n ** BigInt(decimals1));
}

/**
 * The liquidity of a constant-product pool: `⌊√(reserve0 · reserve1)⌋`, the quantity a v2 pair mints its LP shares
 * against. Exact `bigint`.
 */
export function reserveLiquidity(reserve0: bigint, reserve1: bigint): bigint {
  positive(reserve0, 'The reserve of token0');
  positive(reserve1, 'The reserve of token1');
  return integerSquareRoot(reserve0 * reserve1);
}
