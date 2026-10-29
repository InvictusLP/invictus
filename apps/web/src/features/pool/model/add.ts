// Adding to an open position (`add`): the dollars the user types become two token amounts by the pool's quote, the
// same quote a deposit is asked with (ADR-0189), at the position's own range. What is sent is what was quoted.
import { type OperationRequest, type PoolDetail, type PositionList, zapQuoteQuerySchema } from '@invictus/contracts';
import { divideRatios, formatRatio, multiplyRatios, parseRatio, subtractRatios } from '@invictus/core';
import { baseShareAt } from '@/features/positions';
import { exactValue } from '@/lib/measured';
import { type Preferences, speedOf } from '@/lib/preference-values';
import { priceText } from './deposit.ts';
import { quoteQuery } from './zap.ts';

type OpenPosition = PositionList['positions'][number];
type AddSettings = Pick<Preferences, 'slippagePercent' | 'priority' | 'zapAutoBalance'>;

const positive = (text: string | null) => {
  if (text === null) return null;
  try {
    const value = parseRatio(text.trim());
    return value.numerator > 0n ? value : null;
  } catch {
    return null;
  }
};

/**
 * The quote query of an add of `dollars`, or a reason it cannot be asked. The pool's exact prices turn the dollars
 * into tokens and the position's range (in USD) into the pool's price; with auto-balance on, all of it is the quote
 * token and the quote swaps it to the range, otherwise each token is the range's share at the price.
 */
export const addQuery = (
  position: OpenPosition,
  detail: Pick<PoolDetail, 'pool' | 'quotePriceUsd'>,
  dollars: string,
  settings: AddSettings,
): { query: Record<string, string> } | { problem: string } => {
  const amount = positive(dollars);
  if (!amount) return { problem: 'Type an amount in dollars' };
  const basePrice = exactValue(detail.pool.priceUsd);
  const quotePrice = exactValue(detail.quotePriceUsd);
  const baseUsd = positive(basePrice);
  const quoteUsd = positive(quotePrice);
  if (!baseUsd || !quoteUsd) return { problem: 'The prices of the pool are not exact now' };
  const grid = position.liquidity.grid;
  const full = position.rangeLow === null || position.rangeHigh === null || grid === 'none';
  const lowUsd = exactValue(position.rangeLow);
  const highUsd = exactValue(position.rangeHigh);
  if (!full && (lowUsd === null || highUsd === null)) return { problem: 'The range of the position is not known' };
  // The contract exposes chart bars, which may group bins, but no exact per-bin weights to repeat a custom shape.
  if (grid === 'bins' && position.liquidity.strategy === 'custom')
    return { problem: 'The bin weights of the position are not known' };
  const share = full ? 0.5 : baseShareAt(Number(basePrice), Number(lowUsd ?? 0), Number(highUsd ?? 0));
  if (!Number.isFinite(share) || share < 0 || share > 1) return { problem: 'The range of the position is not known' };
  // Only the range's existing geometric share is approximate; budgets and prices stay exact until token rounding.
  const baseShare = parseRatio(share.toFixed(36));
  const quoteShare = subtractRatios(parseRatio('1'), baseShare);
  const [base, quote] = settings.zapAutoBalance
    ? ['', formatRatio(divideRatios(amount, quoteUsd), position.pool.quote.decimals, 'toward-zero')]
    : [
        formatRatio(
          divideRatios(multiplyRatios(amount, baseShare), baseUsd),
          position.pool.base.decimals,
          'toward-zero',
        ),
        formatRatio(
          divideRatios(multiplyRatios(amount, quoteShare), quoteUsd),
          position.pool.quote.decimals,
          'toward-zero',
        ),
      ];
  const query = quoteQuery({
    amounts: { base, quote },
    decimals: { base: position.pool.base.decimals, quote: position.pool.quote.decimals },
    fund: 'tokens',
    balance: settings.zapAutoBalance,
    grid,
    low: full ? '' : priceText(Number(lowUsd ?? 0) / Number(quotePrice)),
    high: full ? '' : priceText(Number(highUsd ?? 0) / Number(quotePrice)),
    full,
    strategy: position.liquidity.strategy ?? 'spot',
    weights: null,
    slippage: settings.slippagePercent,
    speed: speedOf(settings.priority),
  });
  return query ? { query } : { problem: 'The amount could not be put in tokens' };
};

/** The add as the contract takes it, from the query its quote answered; null when that query is not one. */
export const addRequest = (position: OpenPosition, asked: Record<string, string>): OperationRequest | null => {
  const parsed = zapQuoteQuerySchema.safeParse(asked);
  if (!parsed.success) return null;
  const { amountBase, amountQuote, balance, slippage, speed } = parsed.data;
  return {
    kind: 'add',
    positionId: position.id,
    amountBase,
    amountQuote,
    fund: 'tokens',
    balance: balance === 'on',
    slippage,
    speed,
  };
};
