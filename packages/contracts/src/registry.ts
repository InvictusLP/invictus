// Every operation of the API, with its request and response schemas. The OpenAPI document is generated from this
// list (`scripts/generate-openapi.ts`); an operation that is not here is not part of the contract. Mock-only
// operations (`/__mock*`) are not part of it.
import { z } from 'zod';
import {
  cursor,
  decimal,
  percent,
  poolIdentitySchema,
  tokenAmountSchema,
  tokenRefSchema,
  units,
  usd,
} from './common.ts';
import { problemSchema, walletBusyProblemSchema } from './errors.ts';
import {
  accountSchema,
  accountWalletSchema,
  consentRequestSchema,
  identitiesRequestSchema,
  sessionPageSchema,
  sessionRequestSchema,
  stepUpAnswerSchema,
  stepUpChallengeSchema,
  stepUpGrantSchema,
  stepUpRequestSchema,
} from './private/account.ts';
import {
  alertRuleInputSchema,
  alertRulePageSchema,
  alertRuleQuerySchema,
  alertRuleSchema,
  alertRuleUpdateSchema,
  inboxPageSchema,
  inboxQuerySchema,
  inboxReadSchema,
  inboxUnreadSchema,
} from './private/alerts.ts';
import {
  handleCheckQuerySchema,
  handleCheckSchema,
  profileSchema,
  referralCodeClaimSchema,
  referralCodeRequestSchema,
  usernameRequestSchema,
} from './private/handles.ts';
import {
  attemptRequestSchema,
  confirmRequestSchema,
  operationListQuerySchema,
  operationPageSchema,
  operationPathSchema,
  operationRequestSchema,
  operationReviewSchema,
  operationSchema,
  reviewSupersededProblemSchema,
  signingPlanSchema,
  signWindowProblemSchema,
  submitTransactionSchema,
  toSignSchema,
  transactionPathSchema,
} from './private/operations.ts';
import {
  cursorQuerySchema,
  portfolioCalendarSchema,
  portfolioHistoryPageSchema,
  portfolioHistoryQuerySchema,
  portfolioPerformanceSchema,
  portfolioQuerySchema,
  portfolioSummarySchema,
  positionListSchema,
  positionPathSchema,
  positionReplaySchema,
} from './private/portfolio.ts';
import {
  claimPageSchema,
  claimRequestSchema,
  claimSchema,
  leaderboardPageSchema,
  referredPageSchema,
  rewardsSchema,
} from './private/rewards.ts';
import { settingsChangeSchema, settingsDocumentSchema, settingsSchema } from './private/settings.ts';
import {
  approvalPageSchema,
  approvalQuerySchema,
  approvalSchema,
  walletCreateSchema,
  walletListSchema,
  walletPathSchema,
  walletRenameSchema,
} from './private/wallets.ts';
import { liveClientMessageSchema, liveConnection, liveServerMessageSchema } from './public/live.ts';
import {
  announcementsSchema,
  networkStatusSchema,
  searchQuerySchema,
  searchResultSchema,
  tokenListQuerySchema,
  tokenListSchema,
} from './public/market.ts';
import {
  candlePageSchema,
  candleQuerySchema,
  candleSchema,
  depthSchema,
  poolAnalyticsSchema,
  poolDetailSchema,
  poolPathParamsSchema,
  poolStatsSchema,
  rangeEstimateQuerySchema,
  rangeEstimateSchema,
  swapSchema,
} from './public/pool-detail.ts';
import {
  poolFacetsQuerySchema,
  poolFacetsSchema,
  poolListQuerySchema,
  poolPageSchema,
  poolSummarySchema,
} from './public/pools.ts';
import { swapQuoteQuerySchema, swapQuoteSchema, zapQuoteQuerySchema, zapQuoteSchema } from './public/quotes.ts';

/** 409 on confirm: the wallet is held, the review was superseded, or the action is disabled. */
const confirmConflictSchema = /* @__PURE__ */ z.union([
  walletBusyProblemSchema,
  reviewSupersededProblemSchema,
  problemSchema,
]);
/** 409 on a signed step: the sign window passed (a fresh plan), or the review was superseded. */
const signWindowConflictSchema = /* @__PURE__ */ z.union([signWindowProblemSchema, reviewSupersededProblemSchema]);
const pageQuerySchema = /* @__PURE__ */ z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const idPathSchema = /* @__PURE__ */ z.object({ id: operationPathSchema.shape.id });

/** The schemas the document names under `#/components/schemas`; every other schema is written inline. */
export const components = {
  Decimal: decimal,
  Units: units,
  UsdValue: usd,
  PercentValue: percent,
  TokenRef: tokenRefSchema,
  TokenAmount: tokenAmountSchema,
  PoolIdentity: poolIdentitySchema,
  PoolSummary: poolSummarySchema,
  Problem: problemSchema,
  WalletBusyProblem: walletBusyProblemSchema,
  ReviewSupersededProblem: reviewSupersededProblemSchema,
  SignWindowProblem: signWindowProblemSchema,
  ConfirmConflict: confirmConflictSchema,
  SignWindowConflict: signWindowConflictSchema,
  PoolPage: poolPageSchema,
  PoolFacets: poolFacetsSchema,
  SearchResult: searchResultSchema,
  TokenList: tokenListSchema,
  NetworkStatus: networkStatusSchema,
  Announcements: announcementsSchema,
  PoolDetail: poolDetailSchema,
  Candle: candleSchema,
  CandlePage: candlePageSchema,
  Depth: depthSchema,
  PoolAnalytics: poolAnalyticsSchema,
  PoolStats: poolStatsSchema,
  RangeEstimate: rangeEstimateSchema,
  ZapQuote: zapQuoteSchema,
  SwapQuote: swapQuoteSchema,
  Swap: swapSchema,
  LiveClientMessage: liveClientMessageSchema,
  LiveServerMessage: liveServerMessageSchema,
  SessionRequest: sessionRequestSchema,
  Account: accountSchema,
  AccountWallet: accountWalletSchema,
  IdentitiesRequest: identitiesRequestSchema,
  ConsentRequest: consentRequestSchema,
  SessionPage: sessionPageSchema,
  StepUpRequest: stepUpRequestSchema,
  StepUpChallenge: stepUpChallengeSchema,
  StepUpAnswer: stepUpAnswerSchema,
  StepUpGrant: stepUpGrantSchema,
  Settings: settingsSchema,
  SettingsDocument: settingsDocumentSchema,
  SettingsChange: settingsChangeSchema,
  Profile: profileSchema,
  HandleCheck: handleCheckSchema,
  UsernameRequest: usernameRequestSchema,
  WalletList: walletListSchema,
  WalletCreate: walletCreateSchema,
  WalletRename: walletRenameSchema,
  Approval: approvalSchema,
  ApprovalPage: approvalPageSchema,
  PositionList: positionListSchema,
  PositionReplay: positionReplaySchema,
  PortfolioSummary: portfolioSummarySchema,
  PortfolioPerformance: portfolioPerformanceSchema,
  PortfolioHistoryPage: portfolioHistoryPageSchema,
  PortfolioCalendar: portfolioCalendarSchema,
  Rewards: rewardsSchema,
  ReferredPage: referredPageSchema,
  Claim: claimSchema,
  ClaimPage: claimPageSchema,
  ClaimRequest: claimRequestSchema,
  LeaderboardPage: leaderboardPageSchema,
  ReferralCodeRequest: referralCodeRequestSchema,
  ReferralCodeClaim: referralCodeClaimSchema,
  OperationRequest: operationRequestSchema,
  OperationReview: operationReviewSchema,
  Operation: operationSchema,
  OperationPage: operationPageSchema,
  ConfirmRequest: confirmRequestSchema,
  ToSign: toSignSchema,
  SigningPlan: signingPlanSchema,
  SubmitTransaction: submitTransactionSchema,
  AttemptRequest: attemptRequestSchema,
  AlertRuleInput: alertRuleInputSchema,
  AlertRule: alertRuleSchema,
  AlertRuleUpdate: alertRuleUpdateSchema,
  AlertRulePage: alertRulePageSchema,
  InboxPage: inboxPageSchema,
  InboxRead: inboxReadSchema,
  InboxUnread: inboxUnreadSchema,
} satisfies Record<string, z.ZodType>;

const ERROR_STATUSES = [400, 401, 403, 404, 409, 410, 422, 429, 500] as const;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];
export const TAGS = ['Market', 'Live', 'Account', 'Wallets', 'Portfolio', 'Rewards', 'Operations', 'Alerts'] as const;

export type ContractOperation = {
  operationId: string;
  method: 'get' | 'post' | 'patch' | 'delete';
  path: `/v1/${string}`;
  tag: (typeof TAGS)[number];
  summary: string;
  /** `session`: the INVICTUS session cookie; `none`: open to anyone. */
  auth: 'none' | 'session';
  /** A write repeated with the same `Idempotency-Key` is one write. */
  idempotent: boolean;
  request: { path?: z.ZodObject; query?: z.ZodObject; body?: z.ZodType };
  /** The answer on success. `schema` is null only for 202 and 204 answers without a body. */
  response: { status: 200 | 201 | 202 | 204; schema: z.ZodType | null; stream?: 'sse' };
  /** The errors this operation can answer beyond the ones every operation can (400, 401, 429, 500). */
  errors?: Partial<Record<ErrorStatus, z.ZodType>>;
};

const p = problemSchema;
const pool = '/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}';
const get = (
  operationId: string,
  path: ContractOperation['path'],
  tag: ContractOperation['tag'],
  summary: string,
  schema: z.ZodType,
  more: Partial<ContractOperation> = {},
): ContractOperation => ({
  operationId,
  method: 'get',
  path,
  tag,
  summary,
  auth: tag === 'Market' || tag === 'Live' ? 'none' : 'session',
  idempotent: false,
  request: {},
  response: { status: 200, schema },
  ...more,
});
const write = (
  method: 'post' | 'patch' | 'delete',
  operationId: string,
  path: ContractOperation['path'],
  tag: ContractOperation['tag'],
  summary: string,
  request: ContractOperation['request'],
  response: ContractOperation['response'],
  errors: ContractOperation['errors'] = {},
): ContractOperation => ({
  operationId,
  method,
  path,
  tag,
  summary,
  auth: 'session',
  idempotent: method !== 'delete',
  request,
  response,
  errors,
});
const poolPath = { path: poolPathParamsSchema };
const notFound = { 404: p };

export const operations: readonly ContractOperation[] = [
  get('listPools', '/v1/pools', 'Market', 'The Discover list.', poolPageSchema, {
    request: { query: poolListQuerySchema },
  }),
  get('poolFacets', '/v1/pools/facets', 'Market', 'Stored counts per filter choice.', poolFacetsSchema, {
    request: { query: poolFacetsQuerySchema },
  }),
  get('search', '/v1/search', 'Market', 'Pools by pair symbols or address.', searchResultSchema, {
    request: { query: searchQuerySchema },
  }),
  get('tokenList', '/v1/tokens', 'Market', 'The token registry of one chain.', tokenListSchema, {
    request: { query: tokenListQuerySchema },
  }),
  get('networkStatus', '/v1/network', 'Market', 'Chain prices, gas and provider health.', networkStatusSchema),
  get('announcements', '/v1/announcements', 'Market', 'Current updates and banners.', announcementsSchema),
  get('poolPoolDetail', pool, 'Market', 'One pool.', poolDetailSchema, { request: poolPath, errors: notFound }),
  get('poolCandlePage', `${pool}/candles`, 'Market', 'A page of candles.', candlePageSchema, {
    request: { ...poolPath, query: candleQuerySchema },
    errors: notFound,
  }),
  get('poolDepth', `${pool}/depth`, 'Market', 'Liquidity by price bin.', depthSchema, {
    request: poolPath,
    errors: notFound,
  }),
  get('poolPoolAnalytics', `${pool}/analytics`, 'Market', 'Daily fees and volume.', poolAnalyticsSchema, {
    request: poolPath,
    errors: notFound,
  }),
  get('poolPoolStats', `${pool}/stats`, 'Market', 'Trading by window.', poolStatsSchema, {
    request: poolPath,
    errors: notFound,
  }),
  get('poolRangeEstimate', `${pool}/range-estimate`, 'Market', 'A range over past data.', rangeEstimateSchema, {
    request: { ...poolPath, query: rangeEstimateQuerySchema },
    errors: notFound,
  }),
  get('poolZapQuote', `${pool}/zap-quote`, 'Market', 'What a deposit would do now.', zapQuoteSchema, {
    request: { ...poolPath, query: zapQuoteQuerySchema },
    errors: notFound,
  }),
  get('poolSwapQuote', `${pool}/swap-quote`, 'Market', 'What a swap would do now.', swapQuoteSchema, {
    request: { ...poolPath, query: swapQuoteQuerySchema },
    errors: notFound,
  }),
  get('liveEvents', '/v1/live', 'Live', 'Server-Sent Events of the subscribed topics.', liveServerMessageSchema, {
    response: { status: 200, schema: liveServerMessageSchema, stream: 'sse' },
  }),
  {
    ...write(
      'post',
      'sendLiveMessage',
      '/v1/live/{connection}',
      'Live',
      'Subscribe, unsubscribe or resync a topic.',
      { path: z.object({ connection: liveConnection }), body: liveClientMessageSchema },
      { status: 202, schema: null },
      notFound,
    ),
    auth: 'none',
    idempotent: false,
  },
  {
    ...write(
      'post',
      'createSession',
      '/v1/session',
      'Account',
      'Exchange a verified Privy token for a revocable session cookie.',
      { body: sessionRequestSchema },
      { status: 201, schema: accountSchema },
      { 403: p },
    ),
    auth: 'none',
  },
  write('delete', 'deleteSession', '/v1/session', 'Account', 'End this session.', {}, { status: 204, schema: null }),
  get('readMe', '/v1/me', 'Account', 'The signed-in account.', accountSchema),
  write(
    'post',
    'syncIdentities',
    '/v1/me/identities',
    'Account',
    'Re-read linked login methods from Privy.',
    { body: identitiesRequestSchema },
    { status: 200, schema: accountSchema },
  ),
  write(
    'post',
    'acceptConsent',
    '/v1/me/consents',
    'Account',
    'Accept one version of a consent text.',
    { body: consentRequestSchema },
    { status: 200, schema: accountSchema },
  ),
  get('listSessions', '/v1/me/sessions', 'Account', 'Logged-in devices.', sessionPageSchema, {
    request: { query: pageQuerySchema },
  }),
  write(
    'delete',
    'endOtherSessions',
    '/v1/me/sessions',
    'Account',
    'End every other session.',
    {},
    {
      status: 204,
      schema: null,
    },
  ),
  write(
    'delete',
    'revokeSession',
    '/v1/me/sessions/{id}',
    'Account',
    'End one session.',
    { path: idPathSchema },
    { status: 204, schema: null },
    notFound,
  ),
  write(
    'post',
    'startStepUp',
    '/v1/me/step-up',
    'Account',
    'A one-time challenge bound to an action.',
    { body: stepUpRequestSchema },
    { status: 200, schema: stepUpChallengeSchema },
    { 403: p },
  ),
  write(
    'post',
    'finishStepUp',
    '/v1/me/step-up/{id}',
    'Account',
    'Answer a challenge for a single-use proof.',
    { path: idPathSchema, body: stepUpAnswerSchema },
    { status: 200, schema: stepUpGrantSchema },
    { 403: p, 404: p, 410: p },
  ),
  get('readSettings', '/v1/me/settings', 'Account', 'Settings with defaults and bounds.', settingsDocumentSchema),
  write(
    'patch',
    'patchSettings',
    '/v1/me/settings',
    'Account',
    'Change settings by revision.',
    { body: settingsChangeSchema },
    { status: 200, schema: settingsDocumentSchema },
    { 409: p },
  ),
  get('profile', '/v1/me/profile', 'Account', 'The username.', profileSchema),
  get('checkHandle', '/v1/me/handles/check', 'Account', 'What a claim would meet now.', handleCheckSchema, {
    request: { query: handleCheckQuerySchema },
  }),
  write(
    'post',
    'claimUsername',
    '/v1/me/profile/username',
    'Account',
    'Claim a username, first come, first served.',
    { body: usernameRequestSchema },
    { status: 200, schema: profileSchema },
    { 409: p },
  ),
  get('wallets', '/v1/me/wallets', 'Wallets', 'The wallets and what each holds.', walletListSchema),
  write(
    'post',
    'createWallet',
    '/v1/me/wallets',
    'Wallets',
    'Register a wallet made or imported through Privy.',
    { body: walletCreateSchema },
    { status: 201, schema: accountWalletSchema },
    { 403: p, 409: p },
  ),
  write(
    'patch',
    'renameWallet',
    '/v1/me/wallets/{id}',
    'Wallets',
    'Rename a wallet.',
    { path: walletPathSchema, body: walletRenameSchema },
    { status: 200, schema: accountWalletSchema },
    notFound,
  ),
  write(
    'delete',
    'removeWallet',
    '/v1/me/wallets/{id}',
    'Wallets',
    'Stop showing a wallet; its history stays.',
    { path: walletPathSchema },
    { status: 204, schema: null },
    { 404: p, 409: walletBusyProblemSchema },
  ),
  get('listApprovals', '/v1/me/wallets/{id}/approvals', 'Wallets', 'What may spend this wallet.', approvalPageSchema, {
    request: { path: walletPathSchema, query: approvalQuerySchema },
    errors: notFound,
  }),
  get('positions', '/v1/me/positions', 'Portfolio', 'The open positions.', positionListSchema),
  get(
    'positionReplay',
    '/v1/me/positions/{id}/replay',
    'Portfolio',
    'A closed position replayed.',
    positionReplaySchema,
    {
      request: { path: positionPathSchema },
      errors: notFound,
    },
  ),
  get('portfolioSummary', '/v1/me/portfolio/summary', 'Portfolio', 'The portfolio summary.', portfolioSummarySchema, {
    request: { query: portfolioQuerySchema },
  }),
  get(
    'portfolioPerformance',
    '/v1/me/portfolio/performance',
    'Portfolio',
    'Results of the period.',
    portfolioPerformanceSchema,
    { request: { query: portfolioQuerySchema } },
  ),
  get(
    'portfolioHistory',
    '/v1/me/portfolio/history',
    'Portfolio',
    'A further page of results.',
    portfolioHistoryPageSchema,
    {
      request: { query: portfolioHistoryQuerySchema },
    },
  ),
  get(
    'portfolioCalendar',
    '/v1/me/portfolio/calendar',
    'Portfolio',
    'Results by day of a month.',
    portfolioCalendarSchema,
    {
      request: { query: portfolioQuerySchema },
    },
  ),
  get('rewards', '/v1/me/rewards', 'Rewards', 'The rewards summary.', rewardsSchema),
  get('referred', '/v1/me/rewards/referred', 'Rewards', 'Referred users.', referredPageSchema, {
    request: { query: cursorQuerySchema },
  }),
  get('claims', '/v1/me/rewards/claims', 'Rewards', 'Claims, newest first.', claimPageSchema, {
    request: { query: cursorQuerySchema },
  }),
  write(
    'post',
    'createClaim',
    '/v1/me/rewards/claims',
    'Rewards',
    'Claim the whole claimable amount.',
    { body: claimRequestSchema },
    { status: 201, schema: claimSchema },
    { 409: p },
  ),
  get('leaderboard', '/v1/me/rewards/leaderboard', 'Rewards', 'The stored ranking.', leaderboardPageSchema, {
    request: { query: cursorQuerySchema },
  }),
  write(
    'post',
    'claimReferralCode',
    '/v1/me/rewards/code',
    'Rewards',
    'Claim a referral code, first come, first served.',
    { body: referralCodeRequestSchema },
    { status: 200, schema: referralCodeClaimSchema },
    { 409: p },
  ),
  write(
    'post',
    'submitOperation',
    '/v1/operations',
    'Operations',
    'Build, simulate and review an operation. Nothing is signable yet.',
    { body: operationRequestSchema },
    { status: 202, schema: operationSchema },
    { 403: p, 409: p, 422: p },
  ),
  get('listOperations', '/v1/operations', 'Operations', 'Operations, newest first.', operationPageSchema, {
    request: { query: operationListQuerySchema },
  }),
  get('readOperation', '/v1/operations/{id}', 'Operations', 'One operation; polled while open.', operationSchema, {
    request: { path: operationPathSchema },
    errors: notFound,
  }),
  write(
    'delete',
    'abandonOperation',
    '/v1/operations/{id}',
    'Operations',
    'Close a review that was never signed.',
    { path: operationPathSchema },
    { status: 204, schema: null },
    { 404: p, 409: p },
  ),
  write(
    'post',
    'confirmOperation',
    '/v1/operations/{id}/confirm',
    'Operations',
    'The one confirmation: rebuild, simulate, lock the wallet, answer what to sign by when.',
    { path: operationPathSchema, body: confirmRequestSchema },
    { status: 200, schema: signingPlanSchema },
    { 403: p, 404: p, 409: confirmConflictSchema, 410: p, 422: p },
  ),
  write(
    'post',
    'submitTransaction',
    '/v1/operations/{id}/transactions/{index}',
    'Operations',
    'Hand over one signed step, or the hash a linked wallet sent.',
    { path: transactionPathSchema, body: submitTransactionSchema },
    { status: 202, schema: operationSchema },
    { 404: p, 409: signWindowConflictSchema, 422: p },
  ),
  write(
    'post',
    'replaceTransaction',
    '/v1/operations/{id}/attempts',
    'Operations',
    'Speed up or cancel a stuck step with the same nonce.',
    { path: operationPathSchema, body: attemptRequestSchema },
    { status: 200, schema: signingPlanSchema },
    { 404: p, 409: p },
  ),
  get('listAlertRules', '/v1/me/alerts', 'Alerts', 'The alert rules.', alertRulePageSchema, {
    request: { query: alertRuleQuerySchema },
  }),
  write(
    'post',
    'createAlertRule',
    '/v1/me/alerts',
    'Alerts',
    'Create an alert rule.',
    { body: alertRuleInputSchema },
    { status: 201, schema: alertRuleSchema },
    { 409: p },
  ),
  write(
    'patch',
    'updateAlertRule',
    '/v1/me/alerts/{id}',
    'Alerts',
    'Change an alert rule by revision.',
    { path: idPathSchema, body: alertRuleUpdateSchema },
    { status: 200, schema: alertRuleSchema },
    { 404: p, 409: p },
  ),
  write(
    'delete',
    'deleteAlertRule',
    '/v1/me/alerts/{id}',
    'Alerts',
    'Delete an alert rule; its notifications stay.',
    { path: idPathSchema },
    { status: 204, schema: null },
    notFound,
  ),
  get('listInbox', '/v1/me/inbox', 'Alerts', 'Notifications, newest first.', inboxPageSchema, {
    request: { query: inboxQuerySchema },
  }),
  write(
    'patch',
    'markInboxRead',
    '/v1/me/inbox',
    'Alerts',
    'Mark notifications read.',
    { body: inboxReadSchema },
    { status: 200, schema: inboxUnreadSchema },
  ),
];
