import { type PoolPathIdentity, zapQuoteSchema } from '@/internal/schemas/public';
import { useQuote } from './use-quote';

/**
 * The quote of a zap, kept current by ADR-0189 (`useQuote`). `query` null is a request that cannot be made as it
 * stands (a problem the panel already says): nothing is asked for.
 */
export const useZapQuote = (
  identity: PoolPathIdentity,
  query: Record<string, string> | null,
  drift?: (asked: Record<string, string>, next: Record<string, string>) => boolean,
) => useQuote(identity, 'zap-quote', zapQuoteSchema, query, drift);
