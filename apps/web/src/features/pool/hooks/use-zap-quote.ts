import { type PoolPathIdentity, zapQuoteSchema } from '@invictus/schemas';
import { useQuote } from './use-quote';

/**
 * The quote of a zap, kept current (`useQuote`). `query` null is a request that cannot be made as it
 * stands (a problem the panel already says): nothing is asked for.
 */
export const useZapQuote = (identity: PoolPathIdentity, query: Record<string, string> | null, intent?: string) =>
  useQuote(identity, 'zap-quote', zapQuoteSchema, query, intent);
