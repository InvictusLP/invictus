import { type PoolPathIdentity, swapQuoteSchema } from '@invictus/schemas';
import { useQuote } from './use-quote';

/** The quote of a swap in the pool, kept current as a zap's quote is (`useQuote`). */
export const useSwapQuote = (identity: PoolPathIdentity, query: Record<string, string> | null, intent: string) =>
  useQuote(identity, 'swap-quote', swapQuoteSchema, query, intent);
