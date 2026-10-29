import { type PoolPathIdentity, swapQuoteSchema } from '@invictus/contracts';
import { useQuote } from './use-quote';

/** The quote of a swap in the pool, kept current as a zap's quote is (`useQuote`, ADR-0189). */
export const useSwapQuote = (identity: PoolPathIdentity, query: Record<string, string> | null) =>
  useQuote(identity, 'swap-quote', swapQuoteSchema, query);
