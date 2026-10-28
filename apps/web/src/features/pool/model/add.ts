// Adding to an open position (`add`): the dollars the user types become two token amounts by the pool's quote, the
// same quote a deposit is asked with (ADR-0189), at the position's own range. What is sent is what was quoted.
import { zapQuoteQuerySchema } from '@invictus/contracts';
import { baseShareAt } from '@/features/positions';
import type { OpenPosition, OperationRequest } from '@/internal/schemas/private';
import type { PoolDetail } from '@/internal/schemas/public';
import { exactValue, shownNumber } from '@/lib/measured';
import { type Preferences, speedOf } from '@/lib/preference-values';
import { amountText, priceText } from './deposit.ts';
import { quoteQuery } from './zap.ts';

type AddSettings = Pick<Preferences, 'slippagePercent' | 'priority' | 'zapAutoBalance'>;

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
  const amount = Number(dollars);
  if (!(amount > 0)) return { problem: 'Type an amount in dollars' };
  const baseUsd = Number(exactValue(detail.pool.priceUsd));
  const quoteUsd = Number(exactValue(detail.quotePriceUsd));
  if (!(baseUsd > 0 && quoteUsd > 0)) return { problem: 'The prices of the pool are not exact now' };
  const grid = position.liquidity.grid;
  const full = position.rangeLow === null || position.rangeHigh === null || grid === 'none';
  const lowUsd = shownNumber(position.rangeLow);
  const highUsd = shownNumber(position.rangeHigh);
  if (!full && (lowUsd === null || highUsd === null)) return { problem: 'The range of the position is not known' };
  const share = full ? 0.5 : baseShareAt(baseUsd, lowUsd ?? 0, highUsd ?? 0);
  const [base, quote] = settings.zapAutoBalance
    ? ['', amountText(amount / quoteUsd, true)]
    : [amountText((amount * share) / baseUsd, true), amountText((amount * (1 - share)) / quoteUsd, true)];
  const query = quoteQuery({
    amounts: { base, quote },
    decimals: { base: position.pool.base.decimals, quote: position.pool.quote.decimals },
    fund: 'tokens',
    balance: settings.zapAutoBalance,
    grid,
    low: full ? '' : priceText((lowUsd ?? 0) / quoteUsd),
    high: full ? '' : priceText((highUsd ?? 0) / quoteUsd),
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
