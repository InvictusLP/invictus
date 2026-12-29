import type { OperationId } from '@invictus/schemas';

/** Upgrades exercised against the deployed binary in runtime.test.ts. */
export const PORTED_STREAMS = ['streamLiveEvents'] as const satisfies readonly OperationId[];

/** Operations implemented first in Rust and checked against the contract directly. */
export const RUST_ONLY = ['quoteZap'] as const satisfies readonly OperationId[];

/** The reads the Rust router serves. Each has its cases in `market.test.ts`, compared answer for answer. */
export const PORTED = [
  'getNetworkStatus',
  'listAnnouncements',
  'getExchangeRates',
  'listTokens',
  'getToken',
  'searchPools',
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
  'getMe',
  'getSettings',
  'listWallets',
  'listApprovals',
  'listAlertRules',
  'listOperations',
  'getOperation',
  'listPositions',
  'getPositionReplay',
  'getPortfolioSummary',
  'getPortfolioPerformance',
  'listPortfolioHistory',
  'getPortfolioCalendar',
] as const satisfies readonly OperationId[];

/** The writes it serves. Each has its steps in `writes.test.ts`, compared answer for answer and row for row. */
export const PORTED_WRITES = [
  'acceptConsent',
  'updateSettings',
  'claimUsername',
  'claimReferralCode',
  'startStepUp',
  'createWallet',
  'syncIdentities',
  'renameWallet',
  'removeWallet',
  'abandonOperation',
  'createAlertRule',
  'updateAlertRule',
  'deleteAlertRule',
  'markInboxRead',
  'createTelegramLinkCode',
  'revokeSession',
  'endOtherSessions',
  'deleteSession',
  'createSession',
] as const satisfies readonly OperationId[];
