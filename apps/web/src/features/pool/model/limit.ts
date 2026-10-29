import type { Measured } from '@invictus/contracts';
import { divideRatios, multiplyRatios, parseRatio } from '@invictus/core';
import { exactValue } from '@/lib/measured';

const positive = (text: string | null) => {
  if (text === null) return null;
  try {
    const value = parseRatio(text);
    return value.numerator > 0n ? value : null;
  } catch {
    return null;
  }
};

/** Limit estimates stay on bigint ratios until the panel formats them. Only exact measurements may price an order. */
export function limitAmounts({
  side,
  target,
  amount,
  at,
  priceUsd,
  marketCap,
  quoteUsd,
}: {
  side: 'buy' | 'sell';
  target: 'price' | 'market-cap';
  amount: string;
  at: string;
  priceUsd: Measured<string>;
  marketCap: Measured<string>;
  quoteUsd: Measured<string>;
}) {
  const paid = positive(amount);
  const goal = positive(at);
  const price = positive(exactValue(priceUsd));
  const quote = positive(exactValue(quoteUsd));
  const cap = positive(exactValue(marketCap));
  if (!paid || !goal || !price || !quote || (target === 'market-cap' && !cap)) return null;
  const fillPrice = target === 'market-cap' && cap ? multiplyRatios(divideRatios(goal, cap), price) : goal;
  const valueUsd = multiplyRatios(paid, side === 'buy' ? quote : fillPrice);
  const receives = divideRatios(valueUsd, side === 'buy' ? fillPrice : quote);
  return { fillPrice, receives, valueUsd };
}
