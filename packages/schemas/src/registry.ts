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
import { problemSchema, walletBusyProblemSchema, webOnlyProblemSchema } from './errors.ts';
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
  evmTypedDataValueSchema,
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
  positionListQuerySchema,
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
  deliveryPageSchema,
  deliveryQuerySchema,
  telegramLinkCodeSchema,
  telegramLinkSchema,
  telegramStatusQuerySchema,
  telegramStatusSchema,
} from './private/telegram.ts';
import {
  approvalPageSchema,
  approvalQuerySchema,
  approvalSchema,
  walletCreateSchema,
  walletListSchema,
  walletPathSchema,
  walletRenameSchema,
} from './private/wallets.ts';
import { liveClientMessageSchema, liveServerMessageSchema } from './public/live.ts';
import {
  announcementsSchema,
  exchangeRatesSchema,
  networkStatusSchema,
  searchQuerySchema,
  searchResultSchema,
  tokenListQuerySchema,
  tokenListSchema,
  tokenPageSchema,
  tokenPathSchema,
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
const confirmConflictSchema = /* @__PURE__ */ z
  .union([walletBusyProblemSchema, reviewSupersededProblemSchema, problemSchema])
  .meta({ description: 'A 409 on confirm: the wallet is held, the review was superseded, or the action is disabled.' });
/** 409 on a signed step: the sign window passed (a fresh plan), or the review was superseded. */
const signWindowConflictSchema = /* @__PURE__ */ z
  .union([signWindowProblemSchema, reviewSupersededProblemSchema])
  .meta({ description: 'A 409 on a signed step: the sign window passed, or the review was superseded.' });
const pageQuerySchema = /* @__PURE__ */ z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20).meta({ description: 'How many items per page.' }),
});
const idPathSchema = /* @__PURE__ */ z.object({ id: operationPathSchema.shape.id });

/** The schemas the document names under `#/components/schemas`; every other schema is written inline. */
const telegramPosition = positionListSchema.shape.positions.element.meta({
  description: 'An open position of the linked account.',
});
const telegramRuleUpdateSchema = alertRuleUpdateSchema
  .pick({ revision: true, enabled: true, mutedUntil: true })
  .strict()
  .meta({ description: 'Change the state or mute time of a linked account rule.' });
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
  WebOnlyProblem: webOnlyProblemSchema,
  ConfirmConflict: confirmConflictSchema,
  SignWindowConflict: signWindowConflictSchema,
  PoolPage: poolPageSchema,
  PoolFacets: poolFacetsSchema,
  SearchResult: searchResultSchema,
  TokenList: tokenListSchema,
  TokenPage: tokenPageSchema,
  NetworkStatus: networkStatusSchema,
  Announcements: announcementsSchema,
  ExchangeRates: exchangeRatesSchema,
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
  TelegramPosition: telegramPosition,
  TelegramRuleUpdate: telegramRuleUpdateSchema,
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
  EvmTypedDataValue: evmTypedDataValueSchema,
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
  DeliveryPage: deliveryPageSchema,
  TelegramStatus: telegramStatusSchema,
  TelegramLinkCode: telegramLinkCodeSchema,
  TelegramLink: telegramLinkSchema,
} satisfies Record<string, z.ZodType>;

const ERROR_STATUSES = [400, 401, 403, 404, 409, 410, 422, 429, 500, 503] as const;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];
export const TAGS = [
  'Market',
  'Live',
  'Account',
  'Wallets',
  'Portfolio',
  'Rewards',
  'Operations',
  'Alerts',
  'Telegram',
] as const;
export const TAG_DESCRIPTIONS: Record<(typeof TAGS)[number], string> = {
  Market: 'Pools, tokens, quotes and chain status: the same answer for everyone, read from stored data.',
  Live: 'The live stream of pool and account changes, as a WebSocket.',
  Account: 'Sessions, the signed-in account, consents, step-ups, settings and handles.',
  Wallets: "The account's wallets, what they hold and what may spend from them.",
  Portfolio: 'Open positions and the results of the portfolio.',
  Rewards: 'Points, tiers, referrals, the leaderboard and claims.',
  Operations: 'Transactions in two phases: a review nothing signs, then one confirmation and the signed steps.',
  Alerts: 'Alert rules and the inbox their notifications land in.',
  Telegram:
    "Messages the Telegram app pulls and acknowledges, for the app's service credential on the internal listener.",
};

export const CALLERS = ['session', 'service', 'key:read', 'key:trade'] as const;
export type Caller = (typeof CALLERS)[number];

/**
 * The public reads the API answers from its response cache: they carry `ETag` and a public `Cache-Control`, and answer
 * `304` to a matching `If-None-Match`. Every other answer carries `Cache-Control: no-store`. The API's own tests hold
 * this list to the handlers that declare a cache policy.
 */
export const CACHED_READS = [
  'getNetworkStatus',
  'listAnnouncements',
  'listPools',
  'getPoolFacets',
  'getPoolStats',
  'getPool',
  'getPoolDepth',
  'quoteSwap',
  'estimatePoolRange',
  'getPoolAnalytics',
  'listPoolCandles',
  'listTokens',
  'getToken',
  'getExchangeRates',
] as const;

export type ContractOperation = {
  operationId: string;
  method: 'get' | 'post' | 'patch' | 'delete';
  path: `/v1/${string}`;
  tag: (typeof TAGS)[number];
  summary: string;
  /** What the operation does, its effects and its notable errors, for a person or an agent choosing it. */
  description: string;
  /** `session`: the INVICTUS session cookie; `service`: the Telegram app's bearer credential; `none`: open to anyone. */
  auth: 'none' | 'session' | 'service';
  /**
   * Who may call it for a user. `service` acts for the user named in `X-Telegram-User`; `key:read` and `key:trade`
   * are API keys by scope. A caller outside the list is refused with 403 `web_only`.
   */
  callers: readonly Caller[];
  /** A write repeated with the same `Idempotency-Key` is one write. */
  idempotent: boolean;
  request: { path?: z.ZodObject; query?: z.ZodObject; body?: z.ZodType };
  /** The answer on success. `schema` is null only for 202 and 204 answers without a body. */
  response:
    | { status: 200 | 201 | 202 | 204; schema: z.ZodType | null }
    /** 101: the connection becomes a WebSocket; `schema` is a server message, `clientSchema` a client message. */
    | { status: 101; schema: z.ZodType; stream: 'websocket'; clientSchema: z.ZodType };
  /** The errors this operation can answer beyond the ones every operation can (400, 401, 429, 500). */
  errors?: Partial<Record<ErrorStatus, z.ZodType>>;
};

const p = problemSchema;
const pool = '/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}';
type Tag = ContractOperation['tag'];
type Request = ContractOperation['request'];
type Response = ContractOperation['response'];
type Errors = NonNullable<ContractOperation['errors']>;
const ALL_CALLERS: readonly Caller[] = CALLERS;
const READ_CALLERS: readonly Caller[] = ['session', 'service', 'key:read'];
const WRITE_CALLERS: readonly Caller[] = ['session'];
/** The writes that the Telegram app and a trade key may also call; every other write is the web session's alone. */
const SERVICE_WRITES: ReadonlySet<string> = new Set([
  'submitOperation',
  'confirmOperation',
  'abandonOperation',
  'createAlertRule',
  'updateAlertRule',
  'deleteAlertRule',
  'markInboxRead',
  'updateSettings',
]);
/** The request of an operation that takes no path, query or body. */
type NoRequest = { [K in keyof Request]?: never };
type GetExtras = { request?: Request; response?: Response; errors?: Errors };
/** The fields of `Extras` that `get()` and `write()` keep as written, so the registry keeps exact types. */
type Pick_<Extras, Key extends keyof GetExtras, Otherwise> = Extras extends { [K in Key]: infer Value }
  ? Value
  : Otherwise;
const get = <
  const Id extends string,
  const T extends Tag,
  S extends z.ZodType,
  const Extras extends GetExtras = Record<never, never>,
>(
  operationId: Id,
  path: ContractOperation['path'],
  tag: T,
  [summary, description]: readonly [string, string],
  schema: S,
  more?: Extras,
) => ({
  operationId,
  method: 'get' as const,
  path,
  tag,
  summary,
  description,
  auth: (tag === 'Market' || tag === 'Live' ? 'none' : 'session') as T extends 'Market' | 'Live' ? 'none' : 'session',
  callers: (tag === 'Market' || tag === 'Live' ? ALL_CALLERS : READ_CALLERS) as readonly Caller[],
  idempotent: false as const,
  request: (more?.request ?? {}) as Pick_<Extras, 'request', NoRequest> & Request,
  response: (more?.response ?? { status: 200, schema }) as Pick_<Extras, 'response', { status: 200; schema: S }>,
  errors: (more?.errors ?? {}) as Pick_<Extras, 'errors', Errors>,
});
const write = <
  const M extends 'post' | 'patch' | 'delete',
  const Id extends string,
  const T extends Tag,
  const Req extends Request,
  const Res extends Response,
  const Errs extends Errors = Errors,
>(
  method: M,
  operationId: Id,
  path: ContractOperation['path'],
  tag: T,
  [summary, description]: readonly [string, string],
  request: Req,
  response: Res,
  errors: Errs = {} as Errs,
) => ({
  operationId,
  method,
  path,
  tag,
  summary,
  description,
  auth: 'session' as const,
  callers: (SERVICE_WRITES.has(operationId)
    ? [...WRITE_CALLERS, 'service', 'key:trade']
    : WRITE_CALLERS) as readonly Caller[],
  idempotent: (method !== 'delete') as M extends 'delete' ? false : true,
  request: request as Req & Request,
  response,
  errors: errors as Errs & Errors,
});
const poolPath = { path: poolPathParamsSchema };
const linked = <const Op extends ContractOperation>(op: Op) => {
  const { auth: _auth, callers: _callers, ...rest } = op;
  return { ...rest, auth: 'service', callers: ['service'], linkedUser: true } as const;
};
const notFound = { 404: p };

export const operations = [
  get(
    'listPools',
    '/v1/pools',
    'Market',
    [
      'The Discover list.',
      'Lists pools with their stored figures over a timeframe, sorted and filtered, a page at a time. Figures the API cannot vouch for are `unavailable`, never zero.',
    ],
    poolPageSchema,
    {
      request: { query: poolListQuerySchema },
    },
  ),
  get(
    'getPoolFacets',
    '/v1/pools/facets',
    'Market',
    [
      'Stored counts per filter choice.',
      'Counts how many pools each filter choice has on a chain and tab, before any filter. The counts are stored, never counted per request.',
    ],
    poolFacetsSchema,
    {
      request: { query: poolFacetsQuerySchema },
    },
  ),
  get(
    'searchPools',
    '/v1/search',
    'Market',
    [
      'Pools by pair symbols or address.',
      'Finds pools by pair symbols or a token or pool address. An empty query answers the deepest pools.',
    ],
    searchResultSchema,
    {
      request: { query: searchQuerySchema },
    },
  ),
  get(
    'listTokens',
    '/v1/tokens',
    'Market',
    [
      'The token registry of one chain.',
      'Lists the trusted token registry of one chain, with why each token is listed.',
    ],
    tokenListSchema,
    {
      request: { query: tokenListQuerySchema },
    },
  ),
  get(
    'getToken',
    '/v1/tokens/{chain}/{address}',
    'Market',
    [
      'One token by its address.',
      'Answers one token by its address: whether it is on the verified registry, its security read on the server, its price, and what third parties declared about it (description, links, socials, tags, creators, launchpad), each with its source. 404 when no token is at the address.',
    ],
    tokenPageSchema,
    { request: { path: tokenPathSchema }, errors: { 404: p } },
  ),
  get(
    'getNetworkStatus',
    '/v1/network',
    'Market',
    [
      'Chain prices, gas and provider health.',
      "Answers, per chain, the native coin's price, what an ordinary swap costs in gas now, and each RPC provider's latency.",
    ],
    networkStatusSchema,
  ),
  get(
    'listAnnouncements',
    '/v1/announcements',
    'Market',
    ['Current updates and banners.', 'Answers the release notes and banners that apply now.'],
    announcementsSchema,
  ),
  get(
    'getExchangeRates',
    '/v1/rates',
    'Market',
    [
      'What one US dollar is worth.',
      'Answers what one US dollar is worth in each display currency, as the API last read it from its source; a rate it could not read is unavailable.',
    ],
    exchangeRatesSchema,
  ),
  get(
    'getPool',
    pool,
    'Market',
    [
      'One pool.',
      'Answers one pool by the five parts of its path: its tokens, price, liquidity, checks and which actions can be prepared on it now. An invalid identity is 404, never a guess.',
    ],
    poolDetailSchema,
    { request: poolPath, errors: notFound },
  ),
  get(
    'listPoolCandles',
    `${pool}/candles`,
    'Market',
    [
      'A page of candles.',
      'Answers a page of candles of one pool, oldest first, in the quote token or in US dollars. A bucket without trades or data is a gap, never an invented price.',
    ],
    candlePageSchema,
    {
      request: { ...poolPath, query: candleQuerySchema },
      errors: notFound,
    },
  ),
  get(
    'getPoolDepth',
    `${pool}/depth`,
    'Market',
    ['Liquidity by price bin.', "Answers the pool's liquidity in price bins around its current price."],
    depthSchema,
    {
      request: poolPath,
      errors: { ...notFound, 503: p },
    },
  ),
  get(
    'getPoolAnalytics',
    `${pool}/analytics`,
    'Market',
    [
      'Daily fees and volume.',
      "Answers the pool's daily fees and volume; a day without a value has measured status unavailable with a reason.",
    ],
    poolAnalyticsSchema,
    {
      request: poolPath,
      errors: notFound,
    },
  ),
  get(
    'getPoolStats',
    `${pool}/stats`,
    'Market',
    [
      'Trading by window.',
      "Answers the pool's trading summed over each window, shortest first. A window longer than the pool's life is unavailable.",
    ],
    poolStatsSchema,
    {
      request: poolPath,
      errors: notFound,
    },
  ),
  get(
    'estimatePoolRange',
    `${pool}/range-estimate`,
    'Market',
    [
      'A range over past data.',
      'Estimates how a price range would have done over a past window. Always an estimate, never a forecast.',
    ],
    rangeEstimateSchema,
    {
      request: { ...poolPath, query: rangeEstimateQuerySchema },
      errors: { ...notFound, 503: p },
    },
  ),
  get(
    'quoteZap',
    `${pool}/zap-quote`,
    'Market',
    [
      'What a deposit would do now.',
      'Quotes what a deposit into the pool would do now: the swap it needs, the least of each token it may receive and what it costs. A quote is never signed; confirming an operation quotes again.',
    ],
    zapQuoteSchema,
    {
      request: { ...poolPath, query: zapQuoteQuerySchema },
      errors: notFound,
    },
  ),
  get(
    'quoteSwap',
    `${pool}/swap-quote`,
    'Market',
    [
      'What a swap would do now.',
      'Quotes what a swap would do now across the asked sources, the best taken. A quote is never signed; confirming an operation quotes again.',
    ],
    swapQuoteSchema,
    {
      request: { ...poolPath, query: swapQuoteQuerySchema },
      errors: { ...notFound, 503: p },
    },
  ),
  get(
    'streamLiveEvents',
    '/v1/live',
    'Live',
    [
      'WebSocket of the subscribed topics.',
      'Upgrades to a WebSocket of JSON text frames. The client subscribes, unsubscribes or asks a resync; each subscribed topic starts with a snapshot and continues with deltas in revision order. A gap in revisions means the client asks for a resync.',
    ],
    liveServerMessageSchema,
    {
      response: {
        status: 101,
        schema: liveServerMessageSchema,
        stream: 'websocket',
        clientSchema: liveClientMessageSchema,
      },
    },
  ),
  {
    ...write(
      'post',
      'createSession',
      '/v1/session',
      'Account',
      [
        'Exchange a verified Privy token for a revocable session cookie.',
        'Exchanges a Privy access token, verified by the API, for an INVICTUS session in an HttpOnly cookie, and answers the account. 403 when the account may not sign in.',
      ],
      { body: sessionRequestSchema },
      { status: 201, schema: accountSchema },
      { 403: p },
    ),
    auth: 'none',
  },
  write(
    'delete',
    'deleteSession',
    '/v1/session',
    'Account',
    ['End this session.', 'Ends the session of this request and clears its cookie.'],
    {},
    { status: 204, schema: null },
  ),
  get(
    'getMe',
    '/v1/me',
    'Account',
    [
      'The signed-in account.',
      'Answers the signed-in account: its wallets, linked logins and the consents still required before the app opens.',
    ],
    accountSchema,
  ),
  write(
    'post',
    'syncIdentities',
    '/v1/me/identities',
    'Account',
    [
      'Re-read linked login methods from Privy.',
      "Reads the account's linked login methods again from Privy after a link or unlink, and answers the account.",
    ],
    { body: identitiesRequestSchema },
    { status: 200, schema: accountSchema },
  ),
  write(
    'post',
    'acceptConsent',
    '/v1/me/consents',
    'Account',
    [
      'Accept one version of a consent text.',
      'Records the acceptance of one version of a consent text, and answers the account.',
    ],
    { body: consentRequestSchema },
    { status: 200, schema: accountSchema },
  ),
  get(
    'listSessions',
    '/v1/me/sessions',
    'Account',
    ['Logged-in devices.', "Lists the account's signed-in devices, the current one marked."],
    sessionPageSchema,
    {
      request: { query: pageQuerySchema },
    },
  ),
  write(
    'delete',
    'endOtherSessions',
    '/v1/me/sessions',
    'Account',
    ['End every other session.', 'Ends every session of the account but this one.'],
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
    ['End one session.', 'Ends one session of the account by its id.'],
    { path: idPathSchema },
    { status: 204, schema: null },
    notFound,
  ),
  write(
    'post',
    'startStepUp',
    '/v1/me/step-up',
    'Account',
    [
      'A one-time challenge bound to an action.',
      'Starts a step-up: a one-time challenge of 60 seconds bound to one action, such as sending funds out or exporting a key.',
    ],
    { body: stepUpRequestSchema },
    { status: 200, schema: stepUpChallengeSchema },
    { 403: p },
  ),
  write(
    'post',
    'finishStepUp',
    '/v1/me/step-up/{id}',
    'Account',
    [
      'Answer a challenge for a single-use proof.',
      'Answers a step-up challenge with a signature of an embedded wallet, and answers a proof usable once. An expired challenge is 410.',
    ],
    { path: idPathSchema, body: stepUpAnswerSchema },
    { status: 200, schema: stepUpGrantSchema },
    { 403: p, 404: p, 410: p },
  ),
  get(
    'getSettings',
    '/v1/me/settings',
    'Account',
    ['Settings with defaults and bounds.', "Answers the account's settings with their defaults, bounds and revision."],
    settingsDocumentSchema,
  ),
  write(
    'patch',
    'updateSettings',
    '/v1/me/settings',
    'Account',
    [
      'Change settings by revision.',
      'Changes some settings; null resets a field to its default. The revision must be the current one, or the answer is 409 `stale_revision`.',
    ],
    { body: settingsChangeSchema },
    { status: 200, schema: settingsDocumentSchema },
    { 403: webOnlyProblemSchema, 409: p },
  ),
  get(
    'getProfile',
    '/v1/me/profile',
    'Account',
    ['The username.', "Answers the account's username and when it can next be changed."],
    profileSchema,
  ),
  get(
    'checkHandle',
    '/v1/me/handles/check',
    'Account',
    [
      'What a claim would meet now.',
      'Says whether a username or referral code could be claimed now. It holds nothing back for the caller.',
    ],
    handleCheckSchema,
    {
      request: { query: handleCheckQuerySchema },
    },
  ),
  write(
    'post',
    'claimUsername',
    '/v1/me/profile/username',
    'Account',
    [
      'Claim a username, first come, first served.',
      'Claims a username, first come, first served: 409 `taken`, `reserved` or `change_cooldown` when it cannot be.',
    ],
    { body: usernameRequestSchema },
    { status: 200, schema: profileSchema },
    { 409: p },
  ),
  get(
    'listWallets',
    '/v1/me/wallets',
    'Wallets',
    [
      'The wallets and what each holds.',
      "Lists the account's wallets and the registry tokens each holds, with what is held for operations in flight.",
    ],
    walletListSchema,
  ),
  write(
    'post',
    'createWallet',
    '/v1/me/wallets',
    'Wallets',
    [
      'Register a wallet made or imported through Privy.',
      "Registers a wallet made or imported through Privy in the browser, after the API checks it belongs to the session's user. An import needs a step-up; at most five per family.",
    ],
    { body: walletCreateSchema },
    { status: 201, schema: accountWalletSchema },
    { 403: p, 409: p },
  ),
  write(
    'patch',
    'renameWallet',
    '/v1/me/wallets/{id}',
    'Wallets',
    ['Rename a wallet.', 'Renames a wallet of the account.'],
    { path: walletPathSchema, body: walletRenameSchema },
    { status: 200, schema: accountWalletSchema },
    notFound,
  ),
  write(
    'delete',
    'removeWallet',
    '/v1/me/wallets/{id}',
    'Wallets',
    [
      'Stop showing a wallet; its history stays.',
      'Stops showing a wallet; its history stays. A wallet held by an operation in flight is 409 `wallet_busy`.',
    ],
    { path: walletPathSchema },
    { status: 204, schema: null },
    { 404: p, 409: walletBusyProblemSchema },
  ),
  get(
    'listApprovals',
    '/v1/me/wallets/{id}/approvals',
    'Wallets',
    [
      'What may spend this wallet.',
      "Lists what may spend the wallet's tokens: allowances, Permit2 sub-allowances and SPL delegates, the largest value at risk first.",
    ],
    approvalPageSchema,
    {
      request: { path: walletPathSchema, query: approvalQuerySchema },
      errors: notFound,
    },
  ),
  get(
    'listPositions',
    '/v1/me/positions',
    'Portfolio',
    [
      'The open positions.',
      "Lists a page of the account's open positions, the largest deposit first, with their range, value and unclaimed fees.",
    ],
    positionListSchema,
    { request: { query: positionListQuerySchema }, errors: { 503: p } },
  ),
  get(
    'getPositionReplay',
    '/v1/me/positions/{id}/replay',
    'Portfolio',
    [
      'A closed position replayed.',
      "Replays a closed position: its pool's price around the time it was open and its net result at each candle.",
    ],
    positionReplaySchema,
    {
      request: { path: positionPathSchema },
      errors: notFound,
    },
  ),
  get(
    'getPortfolioSummary',
    '/v1/me/portfolio/summary',
    'Portfolio',
    [
      'The portfolio summary.',
      'Answers the portfolio summary for a chain and period: value, active liquidity, results, unclaimed fees, allocation and health.',
    ],
    portfolioSummarySchema,
    {
      request: { query: portfolioQuerySchema },
      errors: { 503: p },
    },
  ),
  get(
    'getPortfolioPerformance',
    '/v1/me/portfolio/performance',
    'Portfolio',
    [
      'Results of the period.',
      'Answers the results of a period: net result, return, fees, volume, win rate, results by day, and the best and worst day.',
    ],
    portfolioPerformanceSchema,
    { request: { query: portfolioQuerySchema } },
  ),
  get(
    'listPortfolioHistory',
    '/v1/me/portfolio/history',
    'Portfolio',
    [
      'A further page of results.',
      'Answers a further page of closed results, after the first page of the performance.',
    ],
    portfolioHistoryPageSchema,
    {
      request: { query: portfolioHistoryQuerySchema },
    },
  ),
  get(
    'getPortfolioCalendar',
    '/v1/me/portfolio/calendar',
    'Portfolio',
    ['Results by day of a month.', 'Answers the results by UTC day of one month.'],
    portfolioCalendarSchema,
    {
      request: { query: portfolioQuerySchema },
    },
  ),
  get(
    'getRewards',
    '/v1/me/rewards',
    'Rewards',
    [
      'The rewards summary.',
      "Answers the account's points, tiers, referral earnings, quests and what is claimable; every rate and threshold is the stored setting, sent in the answer.",
    ],
    rewardsSchema,
  ),
  get(
    'listReferred',
    '/v1/me/rewards/referred',
    'Rewards',
    ['Referred users.', 'Lists the users the account referred, newest first, masked.'],
    referredPageSchema,
    {
      request: { query: cursorQuerySchema },
    },
  ),
  get(
    'listClaims',
    '/v1/me/rewards/claims',
    'Rewards',
    ['Claims, newest first.', "Lists the account's reward claims, newest first, with their payout state."],
    claimPageSchema,
    {
      request: { query: cursorQuerySchema },
    },
  ),
  write(
    'post',
    'createClaim',
    '/v1/me/rewards/claims',
    'Rewards',
    [
      'Claim the whole claimable amount.',
      'Claims the whole claimable amount, paid on the asked chain. 409 when it cannot be claimed now.',
    ],
    { body: claimRequestSchema },
    { status: 201, schema: claimSchema },
    { 409: p },
  ),
  get(
    'listLeaderboard',
    '/v1/me/rewards/leaderboard',
    'Rewards',
    ['The stored ranking.', "Answers a page of the stored ranking by pseudonymous id, with the account's own place."],
    leaderboardPageSchema,
    {
      request: { query: cursorQuerySchema },
    },
  ),
  write(
    'post',
    'claimReferralCode',
    '/v1/me/rewards/code',
    'Rewards',
    [
      'Claim a referral code, first come, first served.',
      'Claims a referral code, first come, first served: 409 `taken`, `reserved` or `change_cooldown` when it cannot be.',
    ],
    { body: referralCodeRequestSchema },
    { status: 200, schema: referralCodeClaimSchema },
    { 409: p },
  ),
  write(
    'post',
    'submitOperation',
    '/v1/operations',
    'Operations',
    [
      'Build, simulate and review an operation. Nothing is signable yet.',
      'Builds, decodes, validates and simulates an operation and answers its review. Nothing is signable yet: `confirmOperation` is the one confirmation.',
    ],
    { body: operationRequestSchema },
    { status: 202, schema: operationSchema },
    { 403: p, 409: p, 422: p },
  ),
  get(
    'listOperations',
    '/v1/operations',
    'Operations',
    [
      'Operations, newest first.',
      "Lists the account's operations, newest first, by kind, subject, or open or final status.",
    ],
    operationPageSchema,
    {
      request: { query: operationListQuerySchema },
    },
  ),
  get(
    'getOperation',
    '/v1/operations/{id}',
    'Operations',
    [
      'One operation; polled while open.',
      'Answers one operation with its steps and their attempts; polled while it is open.',
    ],
    operationSchema,
    {
      request: { path: operationPathSchema },
      errors: notFound,
    },
  ),
  write(
    'delete',
    'abandonOperation',
    '/v1/operations/{id}',
    'Operations',
    ['Close a review that was never signed.', 'Ends a review that was never signed. 409 once a step was signed.'],
    { path: operationPathSchema },
    { status: 204, schema: null },
    { 404: p, 409: p },
  ),
  write(
    'post',
    'confirmOperation',
    '/v1/operations/{id}/confirm',
    'Operations',
    [
      'The one confirmation: rebuild, hold the wallet, answer what to sign by when.',
      "The user's one confirmation: rebuilds and simulates within the reviewed bounds, holds the wallet, and answers what to sign and by when. A fresh build outside the bounds is 409 `review_superseded` with the new review; a blocked review is 422.",
    ],
    { path: operationPathSchema, body: confirmRequestSchema },
    { status: 200, schema: signingPlanSchema },
    { 403: p, 404: p, 409: confirmConflictSchema, 410: p, 422: p },
  ),
  write(
    'post',
    'submitTransaction',
    '/v1/operations/{id}/transactions/{index}',
    'Operations',
    [
      'Hand over one signed step, or the hash a linked wallet sent.',
      'Hands over the signed bytes of one step, or the hash a linked wallet sent. Repeating the same bytes is one submission; past `signBy` the answer is 409 `sign_window_passed` with a fresh plan.',
    ],
    { path: transactionPathSchema, body: submitTransactionSchema },
    { status: 202, schema: operationSchema },
    { 404: p, 409: signWindowConflictSchema, 422: p },
  ),
  write(
    'post',
    'replaceTransaction',
    '/v1/operations/{id}/attempts',
    'Operations',
    [
      'Speed up or cancel a stuck step with the same nonce.',
      'Speeds up or cancels a stuck step with a new attempt at the same nonce, and answers a one-item plan to sign.',
    ],
    { path: operationPathSchema, body: attemptRequestSchema },
    { status: 200, schema: signingPlanSchema },
    { 404: p, 409: p },
  ),
  get(
    'listAlertRules',
    '/v1/me/alerts',
    'Alerts',
    ['The alert rules.', "Lists the account's alert rules."],
    alertRulePageSchema,
    {
      request: { query: alertRuleQuerySchema },
    },
  ),
  write(
    'post',
    'createAlertRule',
    '/v1/me/alerts',
    'Alerts',
    ['Create an alert rule.', 'Creates an alert rule of one kind; the API checks the fields that kind needs.'],
    { body: alertRuleInputSchema },
    { status: 201, schema: alertRuleSchema },
    { 409: p },
  ),
  write(
    'patch',
    'updateAlertRule',
    '/v1/me/alerts/{id}',
    'Alerts',
    [
      'Change an alert rule by revision.',
      'Changes an alert rule; the revision must be the current one, or the answer is 409 `stale_revision`.',
    ],
    { path: idPathSchema, body: alertRuleUpdateSchema },
    { status: 200, schema: alertRuleSchema },
    { 404: p, 409: p },
  ),
  write(
    'delete',
    'deleteAlertRule',
    '/v1/me/alerts/{id}',
    'Alerts',
    ['Delete an alert rule; its notifications stay.', 'Deletes an alert rule; its notifications stay.'],
    { path: idPathSchema },
    { status: 204, schema: null },
    notFound,
  ),
  get(
    'listInbox',
    '/v1/me/inbox',
    'Alerts',
    ['Notifications, newest first.', "Lists the account's notifications, newest first."],
    inboxPageSchema,
    {
      request: { query: inboxQuerySchema },
    },
  ),
  write(
    'patch',
    'markInboxRead',
    '/v1/me/inbox',
    'Alerts',
    ['Mark notifications read.', 'Marks some notifications read, or all of them, and answers the unread count.'],
    { body: inboxReadSchema },
    { status: 200, schema: inboxUnreadSchema },
  ),
  write(
    'post',
    'createTelegramLinkCode',
    '/v1/me/telegram/link-code',
    'Telegram',
    [
      'A one-time code that links a Telegram chat.',
      'Makes a one-time code, valid for ten minutes and for one use, that the user sends to the bot to link a Telegram chat to this account. A new code ends the one before it; 409 `telegram_linked` when a chat is already linked.',
    ],
    {},
    { status: 201, schema: telegramLinkCodeSchema },
    { 409: p },
  ),
  {
    ...write(
      'post',
      'createTelegramLink',
      '/v1/telegram/link',
      'Telegram',
      [
        'Link a Telegram chat with a code.',
        'Creates the link of a chat to an account by redeeming a code for the chat that sent it. A wrong, expired or used code is the same 404; a Telegram user linked to another account is 409 `telegram_taken`.',
      ],
      { body: telegramLinkSchema },
      { status: 204, schema: null },
      { 404: p, 409: p },
    ),
    auth: 'service',
    callers: ['service'],
  },
  {
    ...get(
      'listDeliveries',
      '/v1/telegram/deliveries',
      'Telegram',
      [
        'Pending messages for the Telegram app.',
        'Lists the messages stored for Telegram users and not yet acknowledged, oldest first. A message is listed again until it is acknowledged, so the app deduplicates by id.',
      ],
      deliveryPageSchema,
      { request: { query: deliveryQuerySchema } },
    ),
    auth: 'service',
    callers: ['service'],
  },
  {
    ...get(
      'getTelegramStatus',
      '/v1/telegram/status',
      'Telegram',
      [
        'The linked account at a glance.',
        'Answers the counts the `/status` command shows for the account a Telegram user is linked to. A user not linked to any account is 404, which tells nothing about accounts.',
      ],
      telegramStatusSchema,
      { request: { query: telegramStatusQuerySchema }, errors: notFound },
    ),
    auth: 'service',
    callers: ['service'],
  },
  {
    ...write(
      'post',
      'ackDelivery',
      '/v1/telegram/deliveries/{id}/ack',
      'Telegram',
      [
        'Acknowledge a delivery.',
        'Marks a delivery as sent, so it is not listed again. Acknowledging it twice is one acknowledgement.',
      ],
      { path: idPathSchema },
      { status: 204, schema: null },
      notFound,
    ),
    auth: 'service',
    callers: ['service'],
  },
  linked(
    get(
      'listTelegramPositions',
      '/v1/telegram/positions',
      'Telegram',
      ['List open positions.', 'List open positions for the account linked to the asking Telegram user.'],
      positionListSchema,
      { request: { query: positionListQuerySchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'getTelegramPosition',
      '/v1/telegram/positions/{id}',
      'Telegram',
      ['Show an open position.', 'Show an open position for the account linked to the asking Telegram user.'],
      telegramPosition,
      { request: { path: positionPathSchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'listTelegramInbox',
      '/v1/telegram/inbox',
      'Telegram',
      ['List notifications.', 'List notifications for the account linked to the asking Telegram user.'],
      inboxPageSchema,
      { request: { query: inboxQuerySchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'listTelegramRules',
      '/v1/telegram/rules',
      'Telegram',
      ['List alert rules.', 'List alert rules for the account linked to the asking Telegram user.'],
      alertRulePageSchema,
      { request: { query: alertRuleQuerySchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'getTelegramRule',
      '/v1/telegram/rules/{id}',
      'Telegram',
      [
        'Show a rule and its revision.',
        'Show a rule and its revision for the account linked to the asking Telegram user.',
      ],
      alertRuleSchema,
      { request: { path: idPathSchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'listTelegramWallets',
      '/v1/telegram/wallets',
      'Telegram',
      ['List wallets and balances.', 'List wallets and balances for the account linked to the asking Telegram user.'],
      walletListSchema,
      { request: {}, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'listTelegramSessions',
      '/v1/telegram/sessions',
      'Telegram',
      ['List sessions.', 'List sessions for the account linked to the asking Telegram user.'],
      sessionPageSchema,
      { request: { query: pageQuerySchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    get(
      'getTelegramResult',
      '/v1/telegram/result',
      'Telegram',
      ['Show the portfolio result.', 'Show the portfolio result for the account linked to the asking Telegram user.'],
      portfolioSummarySchema,
      { request: { query: portfolioQuerySchema }, errors: { 404: p, 503: p } },
    ),
  ),
  linked(
    write(
      'patch',
      'markTelegramInboxRead',
      '/v1/telegram/inbox',
      'Telegram',
      ['Mark notifications read.', 'Mark notifications read for the account linked to the asking Telegram user.'],
      { body: inboxReadSchema },
      { status: 200, schema: inboxUnreadSchema },
      { 404: p, 409: p, 503: p },
    ),
  ),
  linked(
    write(
      'patch',
      'updateTelegramRule',
      '/v1/telegram/rules/{id}',
      'Telegram',
      [
        'Switch or mute a rule by revision.',
        'Switch or mute a rule by revision for the account linked to the asking Telegram user.',
      ],
      { path: idPathSchema, body: telegramRuleUpdateSchema },
      { status: 200, schema: alertRuleSchema },
      { 404: p, 409: p, 503: p },
    ),
  ),
  linked(
    write(
      'post',
      'removeTelegramLink',
      '/v1/telegram/unlink',
      'Telegram',
      ['Unlink the asking chat.', 'Unlink the asking chat for the account linked to the asking Telegram user.'],
      {},
      { status: 204, schema: null },
      { 404: p, 409: p, 503: p },
    ),
  ),
  linked(
    write(
      'post',
      'markTelegramUnreachable',
      '/v1/telegram/unreachable',
      'Telegram',
      [
        'Stop delivery to a blocked chat.',
        'Stop delivery to a blocked chat for the account linked to the asking Telegram user.',
      ],
      {},
      { status: 204, schema: null },
      { 404: p, 409: p, 503: p },
    ),
  ),
] as const satisfies readonly ContractOperation[];

/** The id of every operation of the contract. */
export type OperationId = (typeof operations)[number]['operationId'];
/** The operation with this id, with its exact request and response schemas. */
export type OperationById<Id extends OperationId> = Extract<(typeof operations)[number], { operationId: Id }>;
