import type { Measured } from '@invictus/contracts';
import type { ActionSpec } from '@/features/actions';
import type { PoolDetail, PoolPathIdentity, ZapQuote } from '@/internal/schemas/public';
import { formatPrice } from '@/lib/format';
import { isExact, shownNumber, shownValue } from '@/lib/measured';
import type { Preferences } from '@/lib/preference-values';
import { tokenAmountText, tokensText } from '@/lib/units';
import { cents } from '../components/quote-view.tsx';
import { type PriceRange, priceText } from './deposit.ts';
import { poolSubject } from './listed.ts';

/**
 * Why a quote's price impact stops it, in words, or null. An impact that is not exact blocks it whatever the settings
 * (the contract: an unavailable impact blocks), as the limit cannot be checked against it.
 */
export const impactBlocked = (impact: Measured<string>, limitPercent: string): string | null => {
  if (!isExact(impact)) return 'The price impact is not measured, so the swap cannot be checked';
  const percent = Number(impact.value);
  return percent > Number(limitPercent)
    ? `The swap moves the price ${percent.toFixed(2)}%, above your limit of ${limitPercent}% (Settings, Trading)`
    : null;
};

/** Why the settings stop a quote from being sent, in words, or null (Settings: fee limit and price impact). */
export const depositBlocked = (quote: ZapQuote, preferences: Preferences): string | null => {
  const network = quote.fees.networkUsd;
  if (preferences.maxGasUsd !== 'off') {
    if (!isExact(network)) return 'The network fee is not exact, so your gas limit cannot be checked (Settings, Gas)';
    if (Number(network.value) > Number(preferences.maxGasUsd))
      return `The network fee of ${cents(network.value)} is above your limit of $${preferences.maxGasUsd} (Settings, Gas)`;
  }
  // A deposit without a swap moves no price.
  return quote.swap ? impactBlocked(quote.swap.priceImpactPercent, preferences.priceImpactPercent) : null;
};

export function depositPreview(
  identity: PoolPathIdentity,
  pool: PoolDetail['pool'],
  current: ZapQuote,
  priceRange: PriceRange | null,
  preferences: Preferences,
  total: string,
  /** Paid with one coin swapped into the two tokens: the operation is a zap, and shows in the pool's zap history. */
  zapping: boolean,
): ActionSpec {
  const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
  const chain = pool.identity.chain;
  const { deposit, fees, swap } = current;
  const network = shownNumber(fees.networkUsd);
  const platform = shownNumber(fees.platformOpenUsd);
  const saved = swap ? shownValue(swap.savedUsd) : null;
  return {
    title: `Create a position in ${pair}`,
    fields: () => [],
    rows: () => [
      {
        label: 'You pay',
        value: current.pays.map(tokenAmountText).join(' + '),
      },
      {
        label: 'Into the position',
        value: `${tokenAmountText(deposit.base)} + ${tokenAmountText(deposit.quote)}`,
      },
      {
        label: 'Range',
        value: priceRange
          ? `${formatPrice(priceText(priceRange.low))} to ${formatPrice(priceText(priceRange.high))} · ${deposit.shape}`
          : deposit.shape,
      },
      {
        label: 'Least received',
        value: `${tokensText(current.minimum.base, deposit.base.token)} + ${tokensText(current.minimum.quote, deposit.quote.token)}`,
      },
      ...(swap
        ? [
            {
              label: 'Best route',
              value: `${saved === null ? 'Saving not measured' : `Saves ${cents(saved)}`} over ${swap.routes} routes`,
            },
          ]
        : []),
      {
        label: 'Cost to open',
        value: network === null || platform === null ? 'Unknown' : cents(String(network + platform)),
      },
    ],
    blocked: () => depositBlocked(current, preferences),
    commit: () => `Add ${total}`,
    summary: () => (zapping ? `Zap ${total} into ${pair}` : `Add ${total} to ${pair}`),
    progress: () => (zapping ? `Zapping ${total} into ${pair}` : `Creating a position in ${pair}`),
    done: () => (zapping ? `Zapped ${total} into ${pair}` : `Created a position of ${total} in ${pair}`),
    operation: () => ({ kind: zapping ? 'zap' : 'create-position', subjects: [poolSubject(identity)], chain }),
  };
}
