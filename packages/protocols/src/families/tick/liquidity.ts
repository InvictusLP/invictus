const Q96 = 1n << 96n;
const MAX_UINT128 = (1n << 128n) - 1n;

function divide(numerator: bigint, denominator: bigint, roundUp: boolean): bigint {
  const quotient = numerator / denominator;
  return roundUp && numerator % denominator !== 0n ? quotient + 1n : quotient;
}

function validate(sqrtPriceA: bigint, sqrtPriceB: bigint, liquidity: bigint): [bigint, bigint] {
  if (sqrtPriceA <= 0n || sqrtPriceB <= 0n) throw new RangeError('Sqrt price must be positive');
  if (liquidity < 0n || liquidity > MAX_UINT128) throw new RangeError('Liquidity out of range');
  return sqrtPriceA < sqrtPriceB ? [sqrtPriceA, sqrtPriceB] : [sqrtPriceB, sqrtPriceA];
}

/** Token0 base units that `liquidity` covers between two sqrt prices: L · 2^96 · (upper − lower) / (upper · lower). */
export function amount0Delta(sqrtPriceA: bigint, sqrtPriceB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lower, upper] = validate(sqrtPriceA, sqrtPriceB, liquidity);
  return divide((liquidity << 96n) * (upper - lower), upper * lower, roundUp);
}

/** Token1 base units that `liquidity` covers between two sqrt prices: L · (upper − lower) / 2^96. */
export function amount1Delta(sqrtPriceA: bigint, sqrtPriceB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lower, upper] = validate(sqrtPriceA, sqrtPriceB, liquidity);
  return divide(liquidity * (upper - lower), Q96, roundUp);
}

/** A position earns and counts as active liquidity while the pool tick is in [tickLower, tickUpper). */
export function inRange(tick: number, tickLower: number, tickUpper: number): boolean {
  return tickLower <= tick && tick < tickUpper;
}
