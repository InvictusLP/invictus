import type { Measured } from '@invictus/contracts';
import type { Amount, Ratio } from '@invictus/core';
import { amountUsd } from './usd.ts';

export type Swap = Readonly<{
  /** Position in the chain's order; swaps are valued in ascending order. */
  revision: bigint;
  pool: string;
  /** Key of the pool's quote token. */
  quote: string;
  /** The quote side of the swap, unsigned. */
  quoteAmount: Amount;
  /** The pool's price after this swap. */
  poolPrice: Ratio;
}>;

export type SwapValue = Readonly<{ revision: bigint; usd: Measured<Ratio> }>;
export type Coverage = 'complete' | 'partial' | 'none';

/**
 * Values each swap in USD at its quote token's price at the swap's place in the order. The pool prices are those after
 * all swaps up to and including this one; a quote price is recomputed only when a swap hit one of its route pools.
 * Without an `exact` quote price the swap has no USD value and counts toward partial coverage. Never filled by
 * multiplication. O(swaps + recomputes).
 */
export function valueSwaps(
  swaps: readonly Swap[],
  quotes: {
    /** For each token, the pools its price is routed through. */
    routePools: ReadonlyMap<string, ReadonlySet<string>>;
    /** The token's USD price given the pool prices so far. */
    price: (token: string, poolPrices: ReadonlyMap<string, Ratio>) => Measured<Ratio>;
  },
): { values: SwapValue[]; coverage: Coverage } {
  const tokensOfPool = new Map<string, string[]>();
  for (const [token, pools] of quotes.routePools)
    for (const pool of pools) tokensOfPool.set(pool, [...(tokensOfPool.get(pool) ?? []), token]);

  const poolPrices = new Map<string, Ratio>();
  const memo = new Map<string, Measured<Ratio>>();
  const values: SwapValue[] = [];
  let valued = 0;
  for (const swap of [...swaps].sort((a, b) => (a.revision < b.revision ? -1 : a.revision > b.revision ? 1 : 0))) {
    poolPrices.set(swap.pool, swap.poolPrice);
    for (const token of tokensOfPool.get(swap.pool) ?? []) memo.delete(token);
    let price = memo.get(swap.quote);
    if (!price) {
      price = quotes.price(swap.quote, poolPrices);
      memo.set(swap.quote, price);
    }
    if (price.status === 'exact') {
      valued += 1;
      values.push({
        revision: swap.revision,
        usd: { status: 'exact', value: amountUsd(swap.quoteAmount, price.value), observedAt: price.observedAt },
      });
    } else {
      values.push({
        revision: swap.revision,
        usd: {
          status: 'unavailable',
          reason: price.status === 'unavailable' ? price.reason : `quote price is ${price.status}`,
        },
      });
    }
  }
  return { values, coverage: valued === 0 ? 'none' : valued === swaps.length ? 'complete' : 'partial' };
}
