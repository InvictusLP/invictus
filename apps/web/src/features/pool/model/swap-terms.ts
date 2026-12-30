import { compareRatios, parseRatio } from '@invictus/core';
import { type Measured, type SwapQuote, swapQuoteSchema } from '@invictus/schemas';
import { hashKey } from '@tanstack/react-query';
import { isExact } from '@/lib/measured';

/** A swap quote, and whether its answer held a field this app does not know. */
export type ReadSwapQuote = SwapQuote & { unrecognised: boolean };

const hasExtraFields = (raw: unknown, parsed: unknown): boolean => {
  if (!raw || typeof raw !== 'object' || !parsed || typeof parsed !== 'object') return false;
  return Object.entries(raw).some(
    ([key, value]) => !Object.hasOwn(parsed, key) || hasExtraFields(value, Reflect.get(parsed, key)),
  );
};

/** The swap quote's shape. The contract's own drops a field it does not know; this one also says that there was one. */
export const readSwapQuoteSchema = {
  safeParse: (value: unknown, context?: { jitless: boolean }) => {
    const read = swapQuoteSchema.safeParse(value, context);
    if (!read.success) return { success: false as const };
    return { success: true as const, data: { ...read.data, unrecognised: hasExtraFields(value, read.data) } };
  },
};

const atMost = (left: string, right: string) => compareRatios(parseRatio(left), parseRatio(right)) <= 0;
/** A figure that is not exact cannot be called no worse. */
const figureAtMost = (left: Measured<string>, right: Measured<string>) =>
  isExact(left) && isExact(right) && atMost(left.value, right.value);

/**
 * What must be the same in both quotes: everything the comparison below does not grade, so a field added to the
 * contract counts as a change until it is graded. Left out are the times, the price (what is paid over what is
 * received, both compared) and what the sources not taken offered.
 */
const fixedTerms = ({
  asOf,
  expiresAt,
  price,
  minimum,
  priceImpactPercent,
  savedUsd,
  slippagePercent,
  unverified,
  warnings,
  ...quote
}: ReadSwapQuote) => {
  const { valueUsd: paidUsd, ...pays } = quote.pays;
  const { valueUsd: receivedUsd, units, ...receives } = quote.receives;
  const { networkUsd, swapFeePercent, swapFeeUsd, ...fees } = quote.fees;
  const compared = quote.route.compared.map(({ receives: offered, ...source }) => source);
  return hashKey([{ ...quote, pays, receives, fees, route: { ...quote.route, compared } }]);
};

/**
 * Whether the last quote of a swap must be reviewed although "Review before sending" is off: always, unless nothing
 * paid, received, guaranteed or warned about is worse than in the quote on screen, and every figure of both is known.
 */
export const swapNeedsReview = (shown: ReadSwapQuote, last: ReadSwapQuote): boolean =>
  !(
    !shown.unrecognised &&
    !last.unrecognised &&
    shown.route.compared.every((offer) => offer.receives !== null) &&
    last.route.compared.every((offer) => offer.receives !== null) &&
    fixedTerms(shown) === fixedTerms(last) &&
    BigInt(last.receives.units) >= BigInt(shown.receives.units) &&
    BigInt(last.minimum) >= BigInt(shown.minimum) &&
    figureAtMost(shown.receives.valueUsd, last.receives.valueUsd) &&
    figureAtMost(last.pays.valueUsd, shown.pays.valueUsd) &&
    figureAtMost(last.priceImpactPercent, shown.priceImpactPercent) &&
    figureAtMost(last.fees.networkUsd, shown.fees.networkUsd) &&
    figureAtMost(last.fees.swapFeeUsd, shown.fees.swapFeeUsd) &&
    atMost(last.fees.swapFeePercent, shown.fees.swapFeePercent) &&
    atMost(last.slippagePercent, shown.slippagePercent) &&
    isExact(shown.savedUsd) &&
    isExact(last.savedUsd) &&
    last.unverified.every((side) => shown.unverified.includes(side)) &&
    last.warnings.every((warning) => shown.warnings.includes(warning))
  );
