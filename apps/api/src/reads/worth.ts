import type { Measured } from '@invictus/contracts';
import {
  addRatios,
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
  type Ratio,
} from '@invictus/core';

/** Places a US-dollar figure is given to; the rest is cut toward zero. */
const USD_PLACES = 6;
const PERCENT_PLACES = 2;

/** What an amount of tokens is worth: an exact ratio with the state of its price, or why it is not known. */
export type Worth =
  | { readonly ratio: Ratio; readonly status: 'exact' | 'stale'; readonly observedAt: number }
  | { readonly reason: string };

/** `amount` base units of a token of `decimals`, at its price: unvalued, never zero, when the price is not usable. */
export function worthOf(amount: bigint, decimals: number, price: Measured<string>): Worth {
  if (price.status === 'unavailable') return { reason: price.reason };
  if (price.status !== 'exact' && price.status !== 'stale') return { reason: `the token price is ${price.status}` };
  return {
    ratio: multiplyRatios(createRatio(amount, 10n ** BigInt(decimals)), parseRatio(price.value)),
    status: price.status,
    observedAt: price.observedAt,
  };
}

/** The sum of the worths: as old as the oldest and as stale as the stalest; one unvalued part leaves it unvalued. */
export function sumWorth(parts: readonly Worth[], now: number): Worth {
  let sum: Worth = { ratio: createRatio(0n, 1n), status: 'exact', observedAt: now };
  for (const part of parts) {
    if ('reason' in part) return part;
    if ('reason' in sum) return sum;
    sum = {
      ratio: addRatios(sum.ratio, part.ratio),
      status: sum.status === 'stale' || part.status === 'stale' ? 'stale' : 'exact',
      observedAt: Math.min(sum.observedAt, part.observedAt),
    };
  }
  return sum;
}

/** The worth as a US-dollar figure of the wire. */
export const usdOf = (worth: Worth): Measured<string> =>
  'reason' in worth
    ? { status: 'unavailable', reason: worth.reason }
    : {
        status: worth.status,
        value: formatRatio(worth.ratio, USD_PLACES, 'toward-zero'),
        observedAt: worth.observedAt,
      };

/** `part` of `whole` in percent; null when either is unvalued or the whole is nothing. */
export function percentOf(part: Worth, whole: Worth): string | null {
  if ('reason' in part || 'reason' in whole || whole.ratio.numerator === 0n) return null;
  return formatRatio(
    multiplyRatios(divideRatios(part.ratio, whole.ratio), createRatio(100n, 1n)),
    PERCENT_PLACES,
    'toward-zero',
  );
}
