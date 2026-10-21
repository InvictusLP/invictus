# API

The routes of the api (ADR-0183), with their parameters, what each screen calls and how they compare with published
LP APIs. The contract itself lives in `contracts` (ADR-0044); this page is its map and changes with it.

## Rules

- Every route is under `/v1`, lists by cursor (`cursor`, `limit`) and answers RFC 9457 problem details on error
  (ADR-0055, ADR-0083).
- Reads are cacheable `GET`s; writes are `POST`, `PATCH`, `PUT` or `DELETE` with an idempotency key (ADR-0046).
- Options are query parameters, not routes. Exports are data requests answered with a file, within the caps of
  ADR-0072.
- Every value carries its state: exact, stale with its age, unavailable with its reason, disputed with both values
  (FR-121, ADR-0024); provider figures carry their source (ADR-0177).
- A stored chain figure is no older than its pool's activity bound (ADR-0180); a search queues the stale ones it returns.

## Routes

Release is the earliest milestone of the requirements a route serves.

### Public

| Route | Content and main parameters | Requirements | Release |
| --- | --- | --- | --- |
| `GET /v1/pools` | `chain, tab, timeframe, sort, order, min_tvl, min_volume, protocol, fee_tier, launchpad, tag, token, q, cursor, limit, include=facets` | FR-001 to FR-005, FR-007, FR-009 | 0.1 |
| `GET /v1/pools/{chain}/{pool}` | Card, orientation, stats per window, other pools of the pair | FR-020, FR-021, FR-025 | 0.1 |
| `GET …/candles` | `interval, quote=usd\|pair, before, limit` | FR-022, FR-072 | 0.1 |
| `GET …/depth` | Liquidity by tick or bin around the price | FR-023 | 0.1 |
| `GET …/swaps` | Recent swaps without trader identity | FR-025 | 0.2 |
| `GET …/history` | Daily volume, fees, TVL, APR, volatility | FR-026, FR-027, FR-030 | 0.2 |
| `GET /v1/tokens/{chain}/{address}` | Facts, security, every pool of the token | FR-008, FR-010, FR-048 | 0.2 |
| `GET /v1/chains` | Head lag, source health, gas in USD, native price | FR-120, FR-122 | 0.2 |
| `GET /v1/quotes` | `kind=swap\|zap-in\|zap-out, pool, token, amount` | FR-040, FR-041, FR-044, FR-047 | 0.1 |
| `GET /v1/live` | One WebSocket per tab: pool, swaps, positions, balances, operations, inbox | FR-024, FR-061 | 0.1 |
| `GET /v1/leaderboard` | Points leaderboard, pseudonymous | FR-113 | 1.0 |
| `GET /v1/traders` | Published traders ranked | FR-117 | 1.2 |
| `GET /v1/traders/{id}` | A trader's profile and statistics | FR-117 | 1.2 |
| `GET /v1/shares/{id}` | A shared card: figures frozen when shared, no address or account id, amounts hidden if chosen | FR-104 | 0.5 |

A `min_organic` filter on `GET /v1/pools` follows ADR-0181 when it is accepted.

### Session and account

| Route | Content | Requirements | Release |
| --- | --- | --- | --- |
| `POST /v1/session` | Exchanges a Privy token for a session, behind Turnstile | FR-080 | 0.1 |
| `DELETE /v1/session` | Logs out | FR-083 | 0.1 |
| `GET /v1/me` | Account, gate, consents, referral code, settings, pair inversions, watchlist, saved views, liquidity shapes, trader profile, own endpoints, the display currency's rate | FR-006, FR-011, FR-020, FR-081, FR-092 to FR-094 | 0.1 |
| `PATCH /v1/me` | Changes part of that document: settings, consents, watchlist, shapes, referrer, trader profile | FR-006, FR-020, FR-092, FR-111, FR-117 | 0.1 |
| `GET /v1/me/sessions` | Signed-in devices | FR-083 | 0.3 |
| `DELETE /v1/me/sessions/{id}` | Revokes one, or `all` | FR-083 | 0.3 |
| `POST /v1/me/identities` | Links Telegram or a login wallet | FR-080, FR-106 | 0.4 |
| `GET /v1/me/data-requests` | Requests with their status and the file's link until it expires | FR-065, FR-095 | 0.3 |
| `POST /v1/me/data-requests` | A CSV export, a personal data export or an erasure | FR-065, FR-095 | 0.3 |
| `POST /v1/me/shares` | Shares a position, period, portfolio or calendar card | FR-104 | 0.5 |
| `DELETE /v1/me/shares/{id}` | Stops a share | FR-104 | 0.5 |

### Wallets, positions and portfolio

| Route | Content | Requirements | Release |
| --- | --- | --- | --- |
| `GET /v1/me/wallets` | Wallets with balances, canonical and bridged apart | FR-066, FR-088 | 0.1 |
| `POST /v1/me/wallets` | Creates, imports through Privy, or links | FR-085, FR-086 | 0.1 |
| `PATCH /v1/me/wallets/{id}` | Renames; publishes its record (1.2) | FR-085, FR-117 | 0.4 |
| `DELETE /v1/me/wallets/{id}` | Removes | FR-085 | 0.4 |
| `GET /v1/me/wallets/{id}/approvals` | Token approvals to review | FR-049 | 0.4 |
| `GET /v1/me/positions` | `status=open\|closed, chain, wallet, pool, cursor` | FR-028, FR-060, FR-068, FR-070 | 0.1 |
| `GET /v1/me/positions/{id}` | Timeline, fees, time in range, result against holding | FR-062, FR-063 | 0.3 |
| `POST /v1/me/positions/{id}/adjustments` | A cost-basis correction as a ledger entry | FR-071 | 0.3 |
| `GET /v1/me/portfolio` | Value, today's change, unclaimed, allocation, total result | FR-067 | 0.3 |
| `GET /v1/me/portfolio/daily` | `from, to`: result, fees and volume per day; net worth | FR-067, FR-069 | 0.3 |

### Operations, alerts and rewards

| Route | Content | Requirements | Release |
| --- | --- | --- | --- |
| `POST /v1/operations` | Builds, decodes, validates, simulates; answers the review | FR-040 to FR-055, FR-087, FR-089 to FR-091 | 0.1 |
| `POST /v1/operations/{id}/confirm` | The bytes the wallet signed after the confirmation; sends them | FR-050, FR-082, FR-084 | 0.1 |
| `GET /v1/operations/{id}` | Status until final | FR-050 | 0.1 |
| `GET /v1/operations` | The activity log | FR-064 | 0.3 |
| `GET, POST /v1/me/alerts` | Lists and creates alert rules | FR-100 to FR-103 | 0.5 |
| `PATCH, DELETE /v1/me/alerts/{id}` | Changes, mutes, deletes | FR-103 | 0.5 |
| `GET, PATCH /v1/me/inbox` | Notifications and digests; marks them read | FR-103 | 0.5 |
| `GET /v1/me/rewards` | Tiers, points, quests, referrals, claims | FR-111 to FR-113 | 1.0 |
| `POST /v1/me/rewards/claims` | Asks for a payout of claimable credit; paid automatically from the payout wallet, then proven on chain (ADR-0144, ADR-0187) | FR-111, FR-112 | 1.0 |
| `PUT, DELETE /v1/me/follows/{trader}` | Follows or stops following, with the copy settings | FR-118 | 1.2 |

### Automation, from 1.1

| Route | Content | Requirements | Release |
| --- | --- | --- | --- |
| `GET, POST /v1/me/automations` | Rules: rebalancing, compounding, exit rules such as take-profit and stop-loss, within a grant (ADR-0167) | FR-054 | 1.1 |
| `PATCH, DELETE /v1/me/automations/{id}` | Pauses, changes or removes a rule | FR-054 | 1.1 |

### Telegram app

| Route | Content | Requirements | Release |
| --- | --- | --- | --- |
| `GET /v1/telegram/deliveries` | Pending alerts and files for Telegram, service credential only | FR-103, FR-106 | 0.5 |
| `POST /v1/telegram/deliveries/{id}/ack` | Acknowledges one delivery | FR-106 | 0.5 |

The bot's commands call the routes above for the user whose Telegram identity is linked (ADR-0149).

No route of its own: views only (FR-029, FR-096, FR-105, FR-114, FR-123, FR-127); rules on every answer
(FR-121, and FR-128 on sessions, wallets and operations); data coverage (FR-124); the admin app's own routes (FR-110,
FR-115); `security.txt` (FR-125).

## Calls per screen

| Screen | Calls when it opens | After |
| --- | --- | --- |
| Discover | `GET /v1/pools?include=facets` | Live rows; search repeats the call with `q` |
| Workstation | The pool, `/candles`, `/depth` | Live; `/swaps` and `/history` when their tabs open; quotes while typing |
| Token | `GET /v1/tokens/{chain}/{address}` | Live for its pools |
| Positions | `GET /v1/me/positions?status=open` | Live per pool; detail on click |
| Portfolio | `/v1/me/portfolio`, `/daily`, `/wallets` | Performance tab: `positions?status=closed` |
| Closed position replay | The position, its pool's `/candles` | — |
| Status panel | `GET /v1/chains` | Live |
| Settings | `GET /v1/me`, `/sessions` | `PATCH /v1/me` |
| Alerts | `/v1/me/alerts`, `/inbox` | Live inbox |
| Rewards | `/v1/me/rewards`, `/v1/leaderboard` | — |
| Any action | `POST /v1/operations`, then `/confirm` | Status over live |

## Compared with published LP APIs

Read from each provider's official specification on 2026-10-21.

| Capability | INVICTUS | Meteora DLMM | Krystal Cloud | LP Agent |
| --- | --- | --- | --- | --- |
| Pools, search, filters | `GET /v1/pools` | `GET /pools` | `GET /v1/pools` | `GET /pools/discover` |
| Pool detail | `GET /v1/pools/{chain}/{pool}` | `GET /pools/{address}` | `GET /v1/pools/{chain}/{pool}` | `/pools/{id}/info`, `/onchain-stats` |
| Candles | `…/candles` | `…/ohlcv` | — | — |
| Liquidity by tick or bin | `…/depth` | — | `…/ticks` | in `/info` |
| Recent swaps | `…/swaps` | — | `…/transactions` | — |
| Daily series | `…/history` | `…/volume/history` | `…/historical` | — |
| A user's positions | `/v1/me/positions?status=` | `/portfolio/open`, `/portfolio` | `/v1/positions` | `/lp-positions/open`, `/historical` |
| A position's detail and history | `/v1/me/positions/{id}` | `/positions/{address}/historical` | `…/{id}`, `…/transactions` | `/lp-positions/position`, `/logs` |
| Portfolio summary | `/v1/me/portfolio` | `/portfolio/total` | — | `/lp-positions/overview` |
| Result per period | `/v1/me/portfolio/daily` | — | `…/historicalPerformance` | `/lp-positions/revenue/{owner}` |
| Wallet balances | `/v1/me/wallets` | — | `/v1/balances/{wallet}` | `/token/balance` |
| Zap estimate | `/v1/quotes?kind=` | — | — | `/position/zap-out-estimates` |
| Build a transaction | `POST /v1/operations` | SDK | — | `add-tx`, `decrease-tx`, `claim-fee-tx` |
| Send signed bytes | `POST /v1/operations/{id}/confirm` | — | — | `landing-*-tx` |
| Chains | `/v1/chains` | — | `/v1/chains` | — |
| Ranked LPs or traders | `/v1/traders` | — | — | `/pools/{id}/top-lpers` |

Sources: [Meteora DLMM Data API](https://docs.meteora.ag/developer-guides/dlmm/api-reference/overview),
[Krystal Cloud](https://cloud-api.krystal.app/swagger/index.html),
[LP Agent](https://docs.lpagent.io/api-reference/introduction).
