import type { OperationId } from '@invictus/schemas';

/** The operations the Rust router serves. Each has its cases in `market.test.ts`, compared answer for answer. */
export const PORTED = [
  'getNetworkStatus',
  'listAnnouncements',
  'getExchangeRates',
  'listTokens',
  'getToken',
  'listPools',
  'getPoolFacets',
  'getPoolStats',
  'getPoolAnalytics',
  'listPoolCandles',
  'getPoolDepth',
  'getPool',
  'estimatePoolRange',
  'quoteSwap',
  'getProfile',
  'checkHandle',
  'listSessions',
  'listInbox',
  'listLeaderboard',
  'listReferred',
  'listClaims',
] as const satisfies readonly OperationId[];
