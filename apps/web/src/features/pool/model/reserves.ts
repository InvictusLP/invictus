import { addRatios, divideRatios, formatRatio, parseRatio } from '@invictus/core';
import type { Measured, TokenRef } from '@invictus/schemas';
import { times } from '@/lib/fx';
import { isExact } from '@/lib/measured';
import { unitsText } from '@/lib/units';

function inTokens(held: Measured<string>, decimals: number): Measured<string> {
  if (held.status === 'unavailable') return held;
  if (held.status === 'disputed') {
    const [a, b] = held.values;
    return {
      ...held,
      values: [
        { ...a, value: unitsText(a.value, decimals) },
        { ...b, value: unitsText(b.value, decimals) },
      ],
    };
  }
  return { ...held, value: unitsText(held.value, decimals) };
}

export function reserveOf(token: TokenRef, held: Measured<string>, price: Measured<string>) {
  const amount = inTokens(held, token.decimals);
  const worth =
    isExact(amount) && isExact(price) && !price.value.startsWith('-') ? times(amount.value, price.value) : null;
  // A worth is as old as the older of the two readings it is made of.
  const worthAt =
    worth !== null && isExact(amount) && isExact(price) ? Math.min(amount.observedAt, price.observedAt) : null;
  return { token, amount, price, worth, worthAt };
}

export function reserveSplit(base: string | null, quote: string | null) {
  if (base === null || quote === null) return null;
  const left = parseRatio(base);
  const total = addRatios(left, parseRatio(quote));
  if (total.numerator === 0n) return null;
  const fraction = divideRatios(left, total);
  const { numerator, denominator } = fraction;
  const percent = (100n * numerator + denominator / 2n) / denominator;
  const tinyBase = percent === 0n && numerator > 0n;
  const tinyQuote = percent === 100n && numerator < denominator;
  return {
    first: Number(formatRatio(fraction, 6, 'toward-zero')),
    base: tinyBase ? '<1%' : tinyQuote ? '>99%' : `${percent}%`,
    quote: tinyQuote ? '<1%' : tinyBase ? '>99%' : `${100n - percent}%`,
  };
}
