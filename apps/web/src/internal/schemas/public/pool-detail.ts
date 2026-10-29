// The pool page's shapes are the contract's (`@invictus/contracts`); this file keeps the web's old import path alive
// until every importer uses the contract directly.
import type {
  DEPOSIT_FUNDS,
  poolPathSchema,
  SECURITY_CHECKS,
  SWAP_COUNTERS,
  SWAP_SOURCES,
  ZAP_STRATEGIES,
} from '@invictus/contracts';
import type { z } from 'zod';

export {
  BIN_WARNING,
  type Candle,
  CANDLE_INTERVAL_SECONDS,
  CANDLE_INTERVALS,
  CANDLE_LIMIT,
  CANDLE_UNITS,
  type CandleInterval,
  type CandlePage,
  candlePageSchema,
  candleQuerySchema,
  candleSchema,
  DEPOSIT_FUNDS,
  type Depth,
  DEPTH_BIN_LIMIT,
  depthSchema,
  type PoolAnalytics,
  poolAnalyticsSchema,
  type PoolDetail,
  poolDetailSchema,
  poolPathSchema,
  type PoolStats,
  poolStatsSchema,
  type RangeEstimate,
  rangeEstimateQuerySchema,
  rangeEstimateSchema,
  SECURITY_CHECKS,
  SIBLING_LIMIT,
  STATS_WINDOWS,
  type StatsWindow,
  type Swap,
  SWAP_COUNTERS,
  SWAP_LIMIT,
  SWAP_SOURCES,
  type SwapQuote,
  type SwapQuoteQuery,
  swapQuoteQuerySchema,
  swapQuoteSchema,
  type SwapRoute,
  swapRouteSchema,
  swapSchema,
  TOKEN_CATEGORIES,
  type TokenCategory,
  type TokenSecurity,
  tokenSecuritySchema,
  ZAP_LIMIT_USD,
  ZAP_STRATEGIES,
  type ZapQuote,
  type ZapQuoteQuery,
  zapQuoteQuerySchema,
  zapQuoteSchema,
  SPEEDS as ZAP_SPEEDS,
} from '@invictus/contracts';

export type PoolPathIdentity = z.infer<typeof poolPathSchema>;
export type SwapCounter = (typeof SWAP_COUNTERS)[number];
export type SwapSource = (typeof SWAP_SOURCES)[number];
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];
export type ZapStrategy = (typeof ZAP_STRATEGIES)[number];
export type DepositFund = (typeof DEPOSIT_FUNDS)[number];
