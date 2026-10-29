// The portfolio's summary, performance, history, calendar, replay, open positions and wallets are the contract's shapes
// (`@invictus/contracts`); this file keeps the web's old import path alive until every importer uses the contract.
import type {
  PortfolioPerformance,
  PortfolioSummary,
  PositionList,
  portfolioHistoryPageSchema,
} from '@invictus/contracts';
import type { z } from 'zod';

export {
  PORTFOLIO_GROUPS,
  PORTFOLIO_PERIODS,
  POSITION_BAR_LIMIT,
  type PortfolioCalendar,
  type PortfolioPerformance,
  type PortfolioSummary,
  type PositionList,
  type PositionReplay,
  portfolioCalendarSchema,
  portfolioHistoryPageSchema,
  portfolioPerformanceSchema,
  portfolioSummarySchema,
  positionListSchema,
  positionReplaySchema,
  RANGE_STATES,
  type WalletList,
  walletListSchema,
} from '@invictus/contracts';

export type AllocationSlice = PortfolioSummary['allocation']['chain'][number];
export type ResultRow = PortfolioPerformance['rows'][number];
export type PortfolioHistoryPage = z.infer<typeof portfolioHistoryPageSchema>;
export type OpenPosition = PositionList['positions'][number];
