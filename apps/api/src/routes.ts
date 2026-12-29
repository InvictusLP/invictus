import { type ContractOperation, type OperationId, operations } from '@invictus/schemas';
import type { Bound, Erased } from './http/bind.ts';
import { acceptConsent } from './procedures/account/consents.ts';
import { syncIdentities } from './procedures/account/identities.ts';
import { getMe } from './procedures/account/me.ts';
import { checkHandle, claimUsername, getProfile } from './procedures/account/profile.ts';
import { deleteSession, endOtherSessions, listSessions, revokeSession } from './procedures/account/sessions.ts';
import { getSettings, updateSettings } from './procedures/account/settings.ts';
import { createSession } from './procedures/account/sign-in.ts';
import { finishStepUp, startStepUp } from './procedures/account/step-up.ts';
import { createTelegramLink, createTelegramLinkCode } from './procedures/account/telegram.ts';
import { listInbox, markInboxRead } from './procedures/alerts/inbox.ts';
import { createAlertRule, deleteAlertRule, listAlertRules, updateAlertRule } from './procedures/alerts/rules.ts';
import { listAnnouncements } from './procedures/market/announcements.ts';
import { getNetworkStatus } from './procedures/market/network.ts';
import { getPoolFacets, listPools } from './procedures/market/pools.ts';
import { getExchangeRates } from './procedures/market/rates.ts';
import { searchPools } from './procedures/market/search.ts';
import { getToken } from './procedures/market/token.ts';
import { listTokens } from './procedures/market/tokens.ts';
import { abandonOperation } from './procedures/operations/abandon.ts';
import { getOperation, listOperations } from './procedures/operations/read.ts';
import { getPoolAnalytics } from './procedures/pools/analytics.ts';
import { listPoolCandles } from './procedures/pools/candles.ts';
import { getPoolDepth } from './procedures/pools/depth.ts';
import { getPool } from './procedures/pools/detail.ts';
import { estimatePoolRange } from './procedures/pools/range-estimate.ts';
import { getPoolStats } from './procedures/pools/stats.ts';
import { quoteSwap } from './procedures/pools/swap-quote.ts';
import { getPortfolioCalendar } from './procedures/portfolio/calendar.ts';
import { listPortfolioHistory } from './procedures/portfolio/history.ts';
import { getPortfolioPerformance } from './procedures/portfolio/performance.ts';
import { listPositions } from './procedures/portfolio/positions.ts';
import { getPositionReplay } from './procedures/portfolio/replay.ts';
import { getPortfolioSummary } from './procedures/portfolio/summary.ts';
import { claimReferralCode } from './procedures/rewards/code.ts';
import { listLeaderboard } from './procedures/rewards/leaderboard.ts';
import { listClaims, listReferred } from './procedures/rewards/lists.ts';
import { ackDelivery, getTelegramStatus, listDeliveries } from './procedures/telegram/deliveries.ts';
import { listApprovals } from './procedures/wallets/approvals.ts';
import { createWallet } from './procedures/wallets/create.ts';
import { listWallets } from './procedures/wallets/list.ts';
import { removeWallet, renameWallet } from './procedures/wallets/manage.ts';

/** The operations that have a handler. */
export const built = {
  getNetworkStatus,
  listAnnouncements,
  listPools,
  searchPools,
  getPoolFacets,
  getPoolStats,
  getPool,
  getPoolDepth,
  quoteSwap,
  estimatePoolRange,
  getPoolAnalytics,
  listPoolCandles,
  listTokens,
  getToken,
  getExchangeRates,
  deleteSession,
  listSessions,
  endOtherSessions,
  revokeSession,
  getMe,
  createSession,
  acceptConsent,
  listClaims,
  listReferred,
  getPortfolioCalendar,
  listPositions,
  getPortfolioSummary,
  claimReferralCode,
  getPositionReplay,
  getPortfolioPerformance,
  listPortfolioHistory,
  listLeaderboard,
  syncIdentities,
  listAlertRules,
  listInbox,
  markInboxRead,
  createAlertRule,
  updateAlertRule,
  deleteAlertRule,
  getProfile,
  checkHandle,
  claimUsername,
  getSettings,
  updateSettings,
  renameWallet,
  removeWallet,
  listApprovals,
  startStepUp,
  finishStepUp,
  listWallets,
  createWallet,
  listOperations,
  getOperation,
  abandonOperation,
  createTelegramLinkCode,
  createTelegramLink,
  listDeliveries,
  ackDelivery,
  getTelegramStatus,
} satisfies {
  [Id in OperationId]?: Bound<Id>;
};

/** The operations still answered with 501; each task that builds one removes its id here. */
export const NOT_IMPLEMENTED = [
  // Served only by the Rust internal listener.
  'listTelegramPositions',
  'getTelegramPosition',
  'listTelegramInbox',
  'listTelegramRules',
  'getTelegramRule',
  'listTelegramWallets',
  'listTelegramSessions',
  'getTelegramResult',
  'markTelegramInboxRead',
  'updateTelegramRule',
  'removeTelegramLink',
  'markTelegramUnreachable',
  'quoteZap',
  'getRewards',
  'createClaim',
  'submitOperation',
  'confirmOperation',
  'submitTransaction',
  'replaceTransaction',
] as const satisfies readonly Exclude<OperationId, keyof typeof built>[];

/** The operations answered by a WebSocket upgrade of their own route, not by a handler. */
export const STREAMED = ['streamLiveEvents'] as const satisfies readonly Exclude<OperationId, keyof typeof built>[];

// An operation in none of `built`, `NOT_IMPLEMENTED` and `STREAMED` is a type error: no silent gap.
void ({} satisfies Record<
  Exclude<OperationId, keyof typeof built | (typeof NOT_IMPLEMENTED)[number] | (typeof STREAMED)[number]>,
  never
>);

export type Route = { readonly operation: ContractOperation; readonly bound: Erased | undefined };
export type ListenerKind = 'public' | 'internal';

const handlers: Readonly<Record<string, Erased | undefined>> = built;

/** Every registry entry with its handler, if it has one. */
export const routeTable: readonly Route[] = operations.map((operation) => ({
  operation,
  bound: handlers[operation.operationId],
}));

/**
 * The public listener serves what a browser session, a key or anyone may call; the internal one serves what the
 * Telegram app (`service`) may call. An operation open to both is on both.
 */
export const routesFor = (kind: ListenerKind): readonly Route[] =>
  routeTable.filter(({ operation }) =>
    kind === 'internal'
      ? operation.callers.includes('service')
      : operation.callers.some((caller) => caller !== 'service'),
  );
