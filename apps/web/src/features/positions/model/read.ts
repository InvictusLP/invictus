// Reading an open position as the contract sends it (`positionListSchema`): prices and USD figures are measured,
// token amounts are base units at each token's decimals. Every screen reads a position through these, so none of them
// can take a missing figure for zero or write base units as if they were tokens.
import type { OpenPosition } from '@/internal/schemas/private';
import { hasValue, shownNumber, shownValue } from '@/lib/measured';
import { unitsText } from '@/lib/units';

/** Two token amounts of a position's pool, as decimal text. */
export type PairText = { base: string; quote: string };

const pairText = (position: OpenPosition, units: { base: string; quote: string }): PairText => ({
  base: unitsText(units.base, position.pool.base.decimals),
  quote: unitsText(units.quote, position.pool.quote.decimals),
});

/** The base token's price in USD now, or null when it is not known. */
export const priceOf = (position: OpenPosition) => shownNumber(position.price);

/** True for a position across every price: a pool with no price grid has no range. */
export const isFullRange = (position: OpenPosition) => position.rangeLow === null || position.rangeHigh === null;

/** The range's edges in USD, or null for a full-range position or one whose edges are not known. */
export const rangeOf = (position: OpenPosition): { low: number; high: number } | null => {
  const low = shownNumber(position.rangeLow);
  const high = shownNumber(position.rangeHigh);
  return low === null || high === null ? null : { low, high };
};

/** What the position holds, in tokens. */
export const amountsOf = (position: OpenPosition): PairText => pairText(position, position.amounts);

/** The fees earned and not claimed, in tokens, or null while they are not read. */
export const unclaimedOf = (position: OpenPosition): PairText | null =>
  hasValue(position.unclaimed) ? pairText(position, position.unclaimed.value) : null;

/** The fees earned and not claimed, in USD as decimal text, or null while not known. */
export const unclaimedUsdOf = (position: OpenPosition) => shownValue(position.unclaimedUsd);

/** True when the position has fees to claim; false when it has none or they are not known. */
export const hasFees = (position: OpenPosition) => (shownNumber(position.unclaimedUsd) ?? 0) > 0;
