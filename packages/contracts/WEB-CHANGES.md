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
3. **USD can be unvalued.** USD figures are `usd` (measured): positions, portfolio, depth and quotes included.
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
- **Facets are unfiltered:** `poolFacets` takes no list filters and answers the stored counts.
- **Market cap, FDV and supply** are computed on chain and are `unavailable` for circulating supply until a checked
  review exists; the method is in `sources`.
- **Wallet holdings** have no `discovered` listing in 0.1.

## New operations the web calls

abandonOperation, acceptConsent, confirmOperation, createAlertRule, createClaim, createSession, createWallet,
deleteAlertRule, deleteSession, endOtherSessions, finishStepUp, listAlertRules, listApprovals, listInbox,
listSessions, markInboxRead, patchSettings, readMe, readSettings, removeWallet, renameWallet, replaceTransaction,
revokeSession, startStepUp, submitTransaction, syncIdentities, updateAlertRule.

## Operations whose fields change

Counts of request/response fields removed (−), added (+) and changed in type (~). Most additions are the
`measured()` branches and `TokenRef.decimals` expanding inside a field.

| Operation | Route | − | + | ~ |
| --- | --- | --- | --- | --- |
| `claims` | `GET /v1/me/rewards/claims` | 0 | 1 | 0 |
| `listOperations` | `GET /v1/operations` | 9 | 164 | 3 |
| `listPools` | `GET /v1/pools` | 0 | 42 | 3 |
| `networkStatus` | `GET /v1/network` | 0 | 6 | 0 |
| `poolCandlePage` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/candles` | 0 | 8 | 1 |
| `poolDepth` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/depth` | 0 | 6 | 1 |
| `poolFacets` | `GET /v1/pools/facets` | 30 | 0 | 0 |
| `poolPoolAnalytics` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/analytics` | 0 | 4 | 0 |
| `poolPoolDetail` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}` | 3 | 109 | 4 |
| `poolPoolStats` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/stats` | 1 | 16 | 0 |
| `poolRangeEstimate` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/range-estimate` | 0 | 6 | 0 |
| `poolSwapQuote` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/swap-quote` | 4 | 46 | 5 |
| `poolZapQuote` | `GET /v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/zap-quote` | 10 | 79 | 7 |
| `portfolioCalendar` | `GET /v1/me/portfolio/calendar` | 1 | 80 | 16 |
| `portfolioHistory` | `GET /v1/me/portfolio/history` | 1 | 60 | 13 |
| `portfolioPerformance` | `GET /v1/me/portfolio/performance` | 1 | 116 | 20 |
| `portfolioSummary` | `GET /v1/me/portfolio/summary` | 0 | 92 | 19 |
| `positions` | `GET /v1/me/positions` | 2 | 38 | 5 |
| `readOperation` | `GET /v1/operations/{id}` | 8 | 154 | 3 |
| `referred` | `GET /v1/me/rewards/referred` | 0 | 0 | 1 |
| `search` | `GET /v1/search` | 0 | 22 | 2 |
| `submitOperation` | `POST /v1/operations` | 18 | 210 | 4 |
| `tokenList` | `GET /v1/tokens` | 0 | 3 | 1 |
| `wallets` | `GET /v1/me/wallets` | 3 | 10 | 3 |
