import type { ActionSpec } from '@/features/actions';
import type { PoolDetail, PoolPathIdentity, ZapQuote } from '@/internal/schemas/public';
import { formatPrice } from '@/lib/format';
import { isExact } from '@/lib/measured';
import type { Preferences } from '@/lib/preference-values';
import { cents } from '../components/quote-view.tsx';
import { type PriceRange, priceText } from './deposit.ts';
import { poolKeyOf } from './listed.ts';

/** Why the settings stop a quote from being sent, in words, or null (Settings: fee limit and price impact). */
export const depositBlocked = (quote: ZapQuote, preferences: Preferences): string | null => {
  const network = quote.fees.networkUsd;
  if (preferences.maxGasUsd !== 'off') {
    if (!isExact(network)) return 'The network fee is not exact, so your gas limit cannot be checked (Settings, Gas)';
    if (Number(network.value) > Number(preferences.maxGasUsd))
      return `The network fee of ${cents(network.value)} is above your limit of $${preferences.maxGasUsd} (Settings, Gas)`;
  }
  const impact = Number(quote.swap?.priceImpactPercent ?? 0);
  if (impact > Number(preferences.priceImpactPercent))
    return `The swap moves the price ${impact.toFixed(2)}%, above your limit of ${preferences.priceImpactPercent}% (Settings, Trading)`;
  return null;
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
  const network = isExact(fees.networkUsd) ? Number(fees.networkUsd.value) : null;
  return {
    title: `Create a position in ${pair}`,
    fields: () => [],
    rows: () => [
      {
        label: 'You pay',
        value: current.pays.map((paid) => `${formatPrice(paid.amount) ?? paid.amount} ${paid.symbol}`).join(' + '),
      },
      {
        label: 'Into the position',
        value: `${formatPrice(deposit.base.amount) ?? deposit.base.amount} ${pool.base.symbol} + ${formatPrice(deposit.quote.amount) ?? deposit.quote.amount} ${pool.quote.symbol}`,
      },
      {
        label: 'Range',
        value: priceRange
          ? `${formatPrice(priceText(priceRange.low))} to ${formatPrice(priceText(priceRange.high))} · ${deposit.shape}`
          : deposit.shape,
      },
      {
        label: 'Least received',
        value: `${current.minimum.base} ${pool.base.symbol} + ${current.minimum.quote} ${pool.quote.symbol}`,
      },
      ...(swap ? [{ label: 'Best route', value: `Saves ${cents(swap.savedUsd)} over ${swap.routes} routes` }] : []),
      {
        label: 'Cost to open',
        value: network === null ? 'Unknown' : cents(String(network + Number(fees.platformOpenUsd))),
      },
    ],
    blocked: () => depositBlocked(current, preferences),
    commit: () => `Add ${total}`,
    summary: () => (zapping ? `Zap ${total} into ${pair}` : `Add ${total} to ${pair}`),
    progress: () => (zapping ? `Zapping ${total} into ${pair}` : `Creating a position in ${pair}`),
    done: () => (zapping ? `Zapped ${total} into ${pair}` : `Created a position of ${total} in ${pair}`),
    operation: () => ({ kind: zapping ? 'zap' : 'create-position', subjects: [poolKeyOf(identity)], chain }),
  };
}
