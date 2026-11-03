import type { Measured } from '@invictus/contracts';
import { divideRatios, multiplyRatios, type Ratio } from '@invictus/core';

/** The USD price of one whole token0 and of one whole token1. */
export type UsdPrices = Readonly<{ token0: Ratio; token1: Ratio }>;

/**
 * Both tokens' USD prices at a swap, from the pool price (whole token1 per whole token0) and the USD price of the
 * pool's quote token. Only an `exact` quote price gives a value; a stale, provisional, disputed or unavailable one
 * gives none, so the swap counts toward partial coverage and no USD value is made up. A pool price of zero cannot
 * price token1 from token0 and gives none as well.
 */
export function usdPrices(poolPrice: Ratio, quote: Readonly<{ side: 'token0' | 'token1'; price: Measured<Ratio> }>) {
  if (quote.price.status !== 'exact') return null;
  const usd = quote.price.value;
  if (quote.side === 'token1') return { token0: multiplyRatios(poolPrice, usd), token1: usd } satisfies UsdPrices;
  if (poolPrice.numerator === 0n) return null;
  return { token0: usd, token1: divideRatios(usd, poolPrice) } satisfies UsdPrices;
}
