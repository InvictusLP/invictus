import type { PoolPathIdentity } from '@invictus/schemas';
import { readSwapQuoteSchema, swapNeedsReview } from '../model/swap-terms';
import { useQuote } from './use-quote';

/** The quote of a swap in the pool, kept current as a zap's quote is (`useQuote`). */
export const useSwapQuote = (identity: PoolPathIdentity, query: Record<string, string> | null, intent: string) =>
  useQuote(identity, 'swap-quote', readSwapQuoteSchema, query, intent, swapNeedsReview);
