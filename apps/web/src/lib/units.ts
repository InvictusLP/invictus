// A token amount on the wire is base-unit integer text read beside the token's decimals (ADR-0024). The screens write
// it as decimal text; the arithmetic stays in bigint (`@invictus/core`).
import type { TokenAmount } from '@invictus/contracts';
import { formatAmount, fromUnits, parseAmount, toUnits } from '@invictus/core';
import { formatPrice } from './format.ts';

/** A token amount in base units as decimal text at the token's decimals: `1500000` at 6 is `1.500000`. */
export const unitsText = (units: string, decimals: number): string => formatAmount(fromUnits(units, decimals));

/** Base units written short for a screen: `1.5`, `0.0₅1051`. */
export const unitsShort = (units: string, decimals: number): string => {
  const exact = unitsText(units, decimals);
  return formatPrice(exact) ?? exact;
};

/** Base units written short for a screen, with the token's symbol: `1.5 USDC`. */
export const tokensText = (units: string, token: { decimals: number; symbol: string }): string =>
  `${unitsShort(units, token.decimals)} ${token.symbol}`;

/** A token amount of a quote or a holding, written short with its symbol. */
export const tokenAmountText = (amount: Pick<TokenAmount, 'units' | 'token'>): string =>
  tokensText(amount.units, amount.token);

/**
 * What the user typed, as base units at the token's decimals: places past them are cut, so the amount sent is never
 * more than the one typed. An empty field is `0`; anything that is not digits with one point is null.
 */
export const typedUnits = (text: string, decimals: number): string | null => {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (text.trim() === '') return '0';
  if (!match) return null;
  const whole = match[1] ?? '0';
  const fraction = (match[2] ?? '').slice(0, decimals);
  try {
    return toUnits(parseAmount(fraction ? `${whole}.${fraction}` : whole, decimals));
  } catch {
    return null;
  }
};
