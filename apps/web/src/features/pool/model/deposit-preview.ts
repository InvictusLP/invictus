import type { OperationRequest, PoolDetail, ZapQuote } from '@invictus/schemas';
import { type Measured, zapQuoteQuerySchema } from '@invictus/schemas';
import type { ActionSpec } from '@/features/actions/components/action-dialog';
import { formatPrice } from '@/lib/format';
import { isExact, shownValue } from '@/lib/measured';
import type { Preferences } from '@/lib/preference-values';
import { tokenAmountText, tokensText } from '@/lib/units';
import { cents } from '../components/quote-view.tsx';
import { type PriceRange, priceText } from './deposit.ts';
import { sumOf } from './prices.ts';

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

/** Why a deposit cannot be sent, in words, or null: no wallet to pay from, or the settings. */
export const depositStopped = (request: OperationRequest | null, quote: ZapQuote, preferences: Preferences) =>
  request === null ? 'There is no wallet of this chain to deposit from' : depositBlocked(quote, preferences);

/**
 * The deposit as the contract takes it, from the query its quote was asked with: the same amounts in base units, range,
 * shape, slippage and speed, so what is sent is what was quoted. Null when that query does not read as a deposit.
 */
export const depositRequest = (
  pool: PoolDetail['pool'],
  wallet: string,
  asked: Record<string, string>,
  zapping: boolean,
): OperationRequest | null => {
  const parsed = zapQuoteQuerySchema.safeParse(asked);
  if (!parsed.success) return null;
  const query = parsed.data;
  if (query.range === 'custom' && (query.low === undefined || query.high === undefined)) return null;
  const common = {
    pool: pool.identity,
    wallet,
    amountBase: query.amountBase,
    amountQuote: query.amountQuote,
    range:
      query.range === 'custom' && query.low !== undefined && query.high !== undefined
        ? { mode: 'custom' as const, low: query.low, high: query.high }
        : { mode: 'full' as const },
    strategy: query.strategy,
    ...(query.weights === undefined ? {} : { weights: query.weights }),
    slippage: query.slippage,
    speed: query.speed,
  };
  return zapping
    ? { kind: 'zap', ...common, fund: query.fund, balance: query.balance === 'on' }
    : { kind: 'create-position', ...common };
};

export function depositPreview(
  pool: PoolDetail['pool'],
  current: ZapQuote,
  priceRange: PriceRange | null,
  preferences: Preferences,
  total: string,
  /** Paid with one coin swapped into the two tokens: the operation is a zap, and shows in the pool's zap history. */
  zapping: boolean,
  /** What is sent: `depositRequest` of the quote's query, or null when there is no wallet or no such request. */
  request: OperationRequest | null,
): ActionSpec {
  const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
  const { deposit, fees, swap } = current;
  const opening = sumOf([shownValue(fees.networkUsd), shownValue(fees.platformOpenUsd)]);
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
        value: opening === null ? 'Unknown' : cents(opening),
      },
    ],
    blocked: () => depositStopped(request, current, preferences),
    commit: () => `Add ${total}`,
    progress: () => (zapping ? `Zapping ${total} into ${pair}` : `Creating a position in ${pair}`),
    done: () => (zapping ? `Zapped ${total} into ${pair}` : `Created a position of ${total} in ${pair}`),
    operation: () => request ?? [],
  };
}
