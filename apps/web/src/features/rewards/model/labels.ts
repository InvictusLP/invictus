import type { RewardTier } from '@/internal/schemas/private';
import type { TokenCategory } from '@/internal/schemas/public';

// The words of the rewards pages for the stored values they show: text only, nothing is worked out here.

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

/** A tier's number as the brand writes it: `III`. */
export const roman = (level: number) => ROMAN[level - 1] ?? String(level);

/** A decimal text without the zeros it does not need: `1.50` is `1.5`, `20.00` is `20`. */
const plain = (text: string) => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);

/** A fee keeps two decimals, as fees are written everywhere: `0.30%`. */
export const feeText = (text: string) => {
  const [whole = '0', fraction = ''] = text.split('.');
  return `${whole}.${fraction.padEnd(2, '0').slice(0, 2)}%`;
};

/** A share keeps only the decimals it has: `15%`, `12.5%`. */
export const percentText = (text: string) => `${plain(text)}%`;

/** A multiplier of points: `1.5x`. */
export const multiplierText = (text: string) => `${plain(text)}x`;

/** The tier a level names, and the one after it, from the stored ladder. */
export const tierOf = (tiers: readonly RewardTier[], level: number) => ({
  current: tiers.find((tier) => tier.level === level) ?? null,
  next: tiers.find((tier) => tier.level === level + 1) ?? null,
  top: tiers.at(-1)?.level === level,
});

/** A token category as the fees card names it, with the rule that puts a token in it (ADR-0186). */
export const CATEGORY_LABEL: Record<TokenCategory, { name: string; rule: string }> = {
  pegged: { name: 'Pegged', rule: 'Native, wrapped and stable coins only' },
  high: { name: 'Large cap', rule: 'Market cap $500M and above' },
  mid: { name: 'Mid cap', rule: '$20M to $500M' },
  low: { name: 'Small cap', rule: '$1M to $20M' },
  micro: { name: 'Micro cap', rule: 'Under $1M' },
  fresh: { name: 'New token', rule: 'Its first pool is under 7 days old' },
};
