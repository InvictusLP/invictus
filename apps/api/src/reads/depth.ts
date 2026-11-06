import type { Depth, Measured } from '@invictus/contracts';
import { createAmount, createRatio, formatRatio, multiplyRatios, parseRatio, type Ratio } from '@invictus/core';
import { tickDepthBins, tickPointsSchema, usdFigure } from '@invictus/data';
import { sqrtPriceToPrice, tickToPrice } from '@invictus/protocols';
import { missing, priceFigure } from './figure.ts';

/** What one tick pool's depth answer reads, from the stored state, distribution and quote token price. */
export type DepthRow = {
  family: string;
  decimals0: number | null;
  decimals1: number | null;
  /** The pool's price base is token0; else token1. */
  base_is_token0: boolean | null;
  sqrt_price: string | null;
  tick: number | null;
  state_at: string | null;
  depth_state: 'exact' | 'unavailable' | null;
  depth_reason: string | null;
  grid: string | null;
  points: unknown;
  quote_price: string | null;
  quote_price_state: string | null;
  quote_price_reason: string | null;
  quote_price_at: string | null;
};

export type DepthSettings = { binTicks: number; binsEachSide: number; places: number; staleAfterSeconds: number };

/** Why the pool has no depth to show; the caller answers 503 with it. */
export class NoDepth extends Error {}

const inverse = (price: Ratio): Ratio => createRatio(price.denominator, price.numerator);
const units = (value: bigint): string => value.toString();

/**
 * The pool's liquidity in price bins around its price, every price one base token in the quote token. A bin's USD
 * value is both sides at the quote token's USD price and the pool price now, `unavailable` without that price. A pool
 * without its state or distribution, or of a family with no tick grid yet, has no depth: that throws `NoDepth`.
 */
export function depthAnswer(row: DepthRow, now: number, settings: DepthSettings): Depth {
  if (row.family !== 'tick') throw new NoDepth('This pool has no tick grid; its depth is not served yet');
  const { decimals0, decimals1, base_is_token0: baseIs0, sqrt_price: sqrtText, tick, state_at: stateAt } = row;
  if (decimals0 === null || decimals1 === null || baseIs0 === null || sqrtText === null || tick === null)
    throw new NoDepth('The pool state or its token decimals are not stored yet');
  if (row.depth_state === null) throw new NoDepth('The distribution is not stored yet');
  if (row.depth_state === 'unavailable') throw new NoDepth(row.depth_reason ?? 'The distribution is unavailable');
  const points = tickPointsSchema.safeParse(row.points);
  if (!points.success || row.grid !== 'ticks') throw new NoDepth('The stored distribution is not readable');

  const sqrtPrice = BigInt(sqrtText);
  const { bins, active } = tickDepthBins(points.data, { sqrtPrice, tick }, settings.binTicks, settings.binsEachSide);
  const spot = sqrtPriceToPrice(sqrtPrice, decimals0, decimals1);
  const poolPrice = (price01: Ratio): Ratio => (baseIs0 ? price01 : inverse(price01));
  const places = settings.places;

  const quote = priceFigure(
    {
      price: row.quote_price,
      state: row.quote_price_state,
      reason: row.quote_price_reason,
      at: row.quote_price_at,
    },
    { now, staleAfter: settings.staleAfterSeconds },
  );
  const quoteUsd: Measured<Ratio> =
    quote.status === 'exact' || quote.status === 'stale'
      ? { status: quote.status, value: parseRatio(quote.value), observedAt: quote.observedAt }
      : missing(quote.status === 'unavailable' ? quote.reason : 'the quote token price is not settled');
  const baseUsd: Measured<Ratio> =
    quoteUsd.status === 'exact' || quoteUsd.status === 'stale'
      ? { ...quoteUsd, value: multiplyRatios(quoteUsd.value, poolPrice(spot)) }
      : quoteUsd;
  const observedAt = Number(stateAt ?? now);
  const baseDecimals = baseIs0 ? decimals0 : decimals1;
  const quoteDecimals = baseIs0 ? decimals1 : decimals0;

  const wire = bins.map((bin) => {
    const [lower, upper] = [
      tickToPrice(bin.tickLower, decimals0, decimals1),
      tickToPrice(bin.tickUpper, decimals0, decimals1),
    ];
    const [low, high] = baseIs0 ? [lower, upper] : [inverse(upper), inverse(lower)];
    const [baseAtoms, quoteAtoms] = baseIs0 ? [bin.amount0, bin.amount1] : [bin.amount1, bin.amount0];
    const worth = usdFigure([
      { amount: createAmount(baseAtoms, baseDecimals), amountObservedAt: observedAt, price: baseUsd },
      { amount: createAmount(quoteAtoms, quoteDecimals), amountObservedAt: observedAt, price: quoteUsd },
    ]);
    return {
      low: formatRatio(low, places, 'toward-zero'),
      high: formatRatio(high, places, 'toward-zero'),
      base: units(baseAtoms),
      quote: units(quoteAtoms),
      valueUsd:
        worth.status === 'exact' || worth.status === 'stale'
          ? {
              status: worth.status,
              value: formatRatio(worth.value, places, 'toward-zero'),
              observedAt: worth.observedAt,
            }
          : missing(worth.status === 'unavailable' ? worth.reason : 'a token price is not settled'),
    };
  });
  // Bins run from the lowest pool price up; a pool priced the other way round has them in reverse tick order.
  const ordered = baseIs0 ? wire : wire.reverse();
  return {
    grid: 'ticks',
    price: formatRatio(poolPrice(spot), places, 'toward-zero'),
    bins: ordered,
    active: baseIs0 ? active : bins.length - 1 - active,
    asOf: observedAt,
  };
}
