import { amount0Delta, amount1Delta } from './liquidity.ts';

const Q96 = 1n << 96n;
const MAX_UINT160 = (1n << 160n) - 1n;
const MAX_UINT256 = (1n << 256n) - 1n;
/** Fees are parts per million. */
const FEE_DENOMINATOR = 1_000_000n;

const ceilDiv = (numerator: bigint, denominator: bigint): bigint => (numerator + denominator - 1n) / denominator;

/** The sqrt price after `amount` of token0 moves through `liquidity`, rounded up so the pool never pays out extra. */
function nextFromAmount0(sqrtPrice: bigint, liquidity: bigint, amount: bigint, add: boolean): bigint {
  if (amount === 0n) return sqrtPrice;
  const numerator = liquidity << 96n;
  const product = amount * sqrtPrice;
  if (add) {
    const denominator = numerator + product;
    // The pool's own code falls back to a second form when the first overflows 256 bits; so does this port.
    if (product <= MAX_UINT256 && denominator <= MAX_UINT256) return ceilDiv(numerator * sqrtPrice, denominator);
    return ceilDiv(numerator, numerator / sqrtPrice + amount);
  }
  if (product > MAX_UINT256 || numerator <= product) throw new RangeError('Swap output exceeds the pool');
  return ceilDiv(numerator * sqrtPrice, numerator - product);
}

/** The sqrt price after `amount` of token1 moves through `liquidity`, rounded down so the pool never pays out extra. */
function nextFromAmount1(sqrtPrice: bigint, liquidity: bigint, amount: bigint, add: boolean): bigint {
  if (add) {
    const next = sqrtPrice + (amount << 96n) / liquidity;
    if (next > MAX_UINT160) throw new RangeError('Sqrt price out of range');
    return next;
  }
  const quotient = ceilDiv(amount << 96n, liquidity);
  if (sqrtPrice <= quotient) throw new RangeError('Swap output exceeds the pool');
  return sqrtPrice - quotient;
}

/** The sqrt price after an exact input of the token being sold. */
export function nextSqrtPriceFromInput(
  sqrtPrice: bigint,
  liquidity: bigint,
  amountIn: bigint,
  zeroForOne: boolean,
): bigint {
  if (sqrtPrice <= 0n || liquidity <= 0n) throw new RangeError('Sqrt price and liquidity must be positive');
  return zeroForOne
    ? nextFromAmount0(sqrtPrice, liquidity, amountIn, true)
    : nextFromAmount1(sqrtPrice, liquidity, amountIn, true);
}

/** The sqrt price after an exact output of the token being bought. */
export function nextSqrtPriceFromOutput(
  sqrtPrice: bigint,
  liquidity: bigint,
  amountOut: bigint,
  zeroForOne: boolean,
): bigint {
  if (sqrtPrice <= 0n || liquidity <= 0n) throw new RangeError('Sqrt price and liquidity must be positive');
  return zeroForOne
    ? nextFromAmount1(sqrtPrice, liquidity, amountOut, false)
    : nextFromAmount0(sqrtPrice, liquidity, amountOut, false);
}

/** One step of a swap inside a range of constant liquidity. `amountIn` excludes `feeAmount`. */
export type SwapStep = Readonly<{ sqrtPrice: bigint; amountIn: bigint; amountOut: bigint; feeAmount: bigint }>;

/**
 * Swaps toward `sqrtTarget` until `amountRemaining` is spent or the target is reached: positive is an exact input
 * (fee included), negative an exact output. The direction is that of the target from the current price.
 */
export function computeSwapStep(
  sqrtCurrent: bigint,
  sqrtTarget: bigint,
  liquidity: bigint,
  amountRemaining: bigint,
  fee: number,
): SwapStep {
  const feePips = BigInt(fee);
  if (!Number.isInteger(fee) || feePips < 0n || feePips > FEE_DENOMINATOR) throw new RangeError('Fee out of range');
  const zeroForOne = sqrtCurrent >= sqrtTarget;
  const exactIn = amountRemaining >= 0n;
  let sqrtNext: bigint;
  let amountIn = 0n;
  let amountOut = 0n;
  if (exactIn) {
    const remainingLessFee = (amountRemaining * (FEE_DENOMINATOR - feePips)) / FEE_DENOMINATOR;
    amountIn = zeroForOne
      ? amount0Delta(sqrtTarget, sqrtCurrent, liquidity, true)
      : amount1Delta(sqrtCurrent, sqrtTarget, liquidity, true);
    sqrtNext =
      remainingLessFee >= amountIn
        ? sqrtTarget
        : nextSqrtPriceFromInput(sqrtCurrent, liquidity, remainingLessFee, zeroForOne);
  } else {
    amountOut = zeroForOne
      ? amount1Delta(sqrtTarget, sqrtCurrent, liquidity, false)
      : amount0Delta(sqrtCurrent, sqrtTarget, liquidity, false);
    sqrtNext =
      -amountRemaining >= amountOut
        ? sqrtTarget
        : nextSqrtPriceFromOutput(sqrtCurrent, liquidity, -amountRemaining, zeroForOne);
  }
  const reachedTarget = sqrtNext === sqrtTarget;
  if (zeroForOne) {
    if (!(reachedTarget && exactIn)) amountIn = amount0Delta(sqrtNext, sqrtCurrent, liquidity, true);
    if (!(reachedTarget && !exactIn)) amountOut = amount1Delta(sqrtNext, sqrtCurrent, liquidity, false);
  } else {
    if (!(reachedTarget && exactIn)) amountIn = amount1Delta(sqrtCurrent, sqrtNext, liquidity, true);
    if (!(reachedTarget && !exactIn)) amountOut = amount0Delta(sqrtCurrent, sqrtNext, liquidity, false);
  }
  if (!exactIn && amountOut > -amountRemaining) amountOut = -amountRemaining;
  // An input that stops short of the target pays the whole remainder beyond the swapped amount as fee.
  const feeAmount =
    exactIn && !reachedTarget
      ? amountRemaining - amountIn
      : feePips === FEE_DENOMINATOR
        ? amountIn
        : ceilDiv(amountIn * feePips, FEE_DENOMINATOR - feePips);
  return { sqrtPrice: sqrtNext, amountIn, amountOut, feeAmount };
}
