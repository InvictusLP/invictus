# Changes invictus-web makes to consume this contract

`openapi.json` here replaces `invictus-web/contracts/openapi.json`, and the zod in `src/` replaces
`invictus-web/packages/schemas`. Compared by flattening every request and response field of both documents
(2026-10-27): the web had 37 ops, this contract has 61 ops; removed 3, added 27, kept 34.

## Rules that change every screen

1. **Value states.** Every figure that can be missing is `measured()`: `{status, value, observedAt}` for `exact` and
   `stale`, plus `source` for `provisional`, `values` (two sources) for `disputed`, and `{status: 'unavailable',
   reason}` with no value. The web's `ok`/`unknown` states go. A formatter shows `unavailable` with its reason, a
   dispute with both values, and never renders a missing value as `0` (ADR-0024).
2. **Token amounts in base units.** Token amounts are integer strings in base units (`units`, `signedUnits`) with
   the token's `decimals` on its `TokenRef`; the web divides by `10^decimals` to display. Prices, USD and percents stay
   decimal strings. Every token object carries `decimals`.
3. **USD can be unvalued.** USD figures are `usd` (measured): listPositions, portfolio, depth and quotes included.
4. **Errors are RFC 9457 problem details** (`application/problem+json`) with `code` and, when a retry makes sense,
   `retryAfterSeconds`; a busy wallet answers `wallet_busy`. The web's `ApiError` handling maps to these.
5. **No mock routes in the contract.** `mockControls`, `mockManifest` and `setMockScenario` are gone; the mock layer
   stays in the web for development only and is never built into production.

## Flows that change

- **Operations are two-phase.** `submitOperation` creates and reviews; `confirmOperation` returns what to sign
  (`toSign`) and the time to sign by (`signBy`); `submitTransaction` sends the signed bytes; `replaceTransaction`
  speeds up or cancels; `abandonOperation` ends it. Steps are signed one after another after one confirmation.
  Solana's blockhash is fetched at confirm.
- **Sessions are INVICTUS's own:** `createSession` from a verified Privy token, `listSessions`, `revokeSession`,
  `endOtherSessions`, `deleteSession`; step-up through `startStepUp` and `finishStepUp`.
- **Facets are unfiltered:** `getPoolFacets` takes no list filters and answers the stored counts.
- **Market cap, FDV and supply** are computed on chain and are `unavailable` for circulating supply until a checked
  review exists; the method is in `sources`.
- **Wallet holdings** have no `discovered` listing in 0.1.

## New operations the web calls

abandonOperation, acceptConsent, confirmOperation, createAlertRule, createClaim, createSession, createWallet,
deleteAlertRule, deleteSession, endOtherSessions, finishStepUp, listAlertRules, listApprovals, listInbox,
listSessions, markInboxRead, updateSettings, getMe, getSettings, removeWallet, renameWallet, replaceTransaction,
revokeSession, startStepUp, submitTransaction, syncIdentities, updateAlertRule.

## Operation ids, verb first

Every `operationId` starts with what it does (`list`, `get`, `create`, `update`, `quote`, …), the name an agent picks
a tool by; a read never starts with a write's verb. A client generated from the document follows the new names:

| Before | Now |
| --- | --- |
| `announcements` | `listAnnouncements` |
| `claims` | `listClaims` |
| `leaderboard` | `listLeaderboard` |
| `liveEvents` | `streamLiveEvents` |
| `networkStatus` | `getNetworkStatus` |
| `patchSettings` | `updateSettings` |
| `poolCandlePage` | `listPoolCandles` |
| `poolDepth` | `getPoolDepth` |
| `poolFacets` | `getPoolFacets` |
| `poolPoolAnalytics` | `getPoolAnalytics` |
| `poolPoolDetail` | `getPool` |
| `poolPoolStats` | `getPoolStats` |
| `poolRangeEstimate` | `estimatePoolRange` |
| `poolSwapQuote` | `quoteSwap` |
| `poolZapQuote` | `quoteZap` |
| `portfolioCalendar` | `getPortfolioCalendar` |
| `portfolioHistory` | `listPortfolioHistory` |
| `portfolioPerformance` | `getPortfolioPerformance` |
| `portfolioSummary` | `getPortfolioSummary` |
| `positionReplay` | `getPositionReplay` |
| `positions` | `listPositions` |
| `profile` | `getProfile` |
| `readMe` | `getMe` |
| `readOperation` | `getOperation` |
| `readSettings` | `getSettings` |
| `referred` | `listReferred` |
| `rewards` | `getRewards` |
| `search` | `searchPools` |
| `tokenList` | `listTokens` |
| `wallets` | `listWallets` |

## The document describes itself

Every operation has a description, every tag, parameter, named schema and request field too, and shared values
carry examples that pass their own schema; CI fails a change that drops one. Problem details gain the optional
`instance` of RFC 9457. `OperationPage` loses a stray `percent` field the web never had.

## Operations whose fields change

Counts of request/response fields removed (−), added (+) and changed in type (~). Most additions are the
`measured()` branches and `TokenRef.decimals` expanding inside a field.

| Operation | Route | − | + | ~ |
| --- | --- | --- | --- | --- |
| `listClaims` | `GET /v1/me/rewards/claims` | 0 | 1 | 0 |
| `listOperations` | `GET /v1/operations` | 9 | 164 | 3 |
| `listPools` | `GET /v1/pools` | 0 | 42 | 3 |
| `getNetworkStatus` | `GET /v1/network` | 0 | 6 | 0 |
| `listPoolCandles` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/candles` | 0 | 8 | 1 |
| `getPoolDepth` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/depth` | 0 | 6 | 1 |
| `getPoolFacets` | `GET /v1/pools/facets` | 30 | 0 | 0 |
| `getPoolAnalytics` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/analytics` | 0 | 4 | 0 |
| `getPool` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}` | 3 | 109 | 4 |
| `getPoolStats` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/stats` | 1 | 16 | 0 |
| `estimatePoolRange` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/range-estimate` | 0 | 6 | 0 |
| `quoteSwap` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/swap-quote` | 4 | 46 | 5 |
| `quoteZap` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/zap-quote` | 10 | 79 | 7 |
| `getPortfolioCalendar` | `GET /v1/me/portfolio/calendar` | 1 | 80 | 16 |
| `listPortfolioHistory` | `GET /v1/me/portfolio/history` | 1 | 60 | 13 |
| `getPortfolioPerformance` | `GET /v1/me/portfolio/performance` | 1 | 116 | 20 |
| `getPortfolioSummary` | `GET /v1/me/portfolio/summary` | 0 | 92 | 19 |
| `listPositions` | `GET /v1/me/positions` | 2 | 38 | 5 |
| `getOperation` | `GET /v1/operations/{id}` | 8 | 154 | 3 |
| `listReferred` | `GET /v1/me/rewards/referred` | 0 | 0 | 1 |
| `searchPools` | `GET /v1/search` | 0 | 22 | 2 |
| `submitOperation` | `POST /v1/operations` | 18 | 210 | 4 |
| `listTokens` | `GET /v1/tokens` | 0 | 3 | 1 |
| `listWallets` | `GET /v1/me/wallets` | 3 | 10 | 3 |
