# Delivery plan

What is built, in which order, from the indexer to the screens, milestone by milestone. Each work package names the
components it changes, what it needs first, the requirements it delivers and the evidence that closes it. The design is
in [docs/design](../design/README.md), the end-to-end path in [pipeline.md](../design/pipeline.md); the milestones and
their scope are in [requirements](../requirements/README.md).

## How a work package is delivered

Each work package has its own page with its goal, scope, what to read first, ordered steps, the pull requests it
is split into, its tests, the evidence that closes it, its security notes and its rollback.

- A work package is a series of pull requests near 400 changed lines each (ADR-0018). A complex one opens as a draft
  with [its plan](../templates/plan.md) before code and waits for the owner (ADR-0152, ADR-0171).
- Every acceptance criterion becomes a test that names its id (ADR-0151); a component's spec changes with its code
  (ADR-0161).
- A work package is done when its evidence is shown by its command and output, not when it is merged (ADR-0162).
- A milestone closes on the release gate: production build, executed tests, validated stories (NFR-065).
- Held by every work package, checked in CI or review rather than delivered once: no high advisory or disallowed
  license (NFR-034), secrets rotated and never committed (NFR-035), the threat model updated with each boundary it
  touches (NFR-036), pull request size, plan and evidence (NFR-061), import boundaries and no unused code (NFR-062),
  one image with reversible migrations (NFR-063), delivery metrics (NFR-064), code built from this repository's
  research (NFR-080), the repository's process (NFR-081).

## 0.1: the first slice

Robinhood with Uniswap v3 and v4, from a chain read to a signed transaction (ADR-0119). Solana and the other chains wait
for 0.2.

<!-- diagram: delivery-plan -->
```mermaid
%% The work packages of milestone 0.1, the first slice, and what each needs first. ADR-0119.
flowchart TD
  wp01[WP-01 Foundations] --> wp02[WP-02 Database]
  wp01 --> wp03[WP-03 Chain transport]
  wp01 --> wp04[WP-04 Protocol adapters]
  wp03 & wp04 --> wp05[WP-05 Indexer tail and registry]
  wp05 --> wp06[WP-06 Transform]
  wp02 & wp06 --> wp07[WP-07 Refresh and load]
  wp07 --> wp08[WP-08 Reads and live]
  wp01 & wp02 --> wp09[WP-09 Session and wallet]
  wp04 & wp08 & wp09 --> wp10[WP-10 Operations]
  wp06 & wp08 --> wp11[WP-11 Positions]
  wp08 & wp09 & wp10 & wp11 --> wp12[WP-12 Web move-in]
  wp12 --> wp13[WP-13 Slice gate]
  wp13 --> m02([0.2 read-only on seven chains])
```

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-01](WP-01-foundations.md) Foundations | All | Units and exact math, chains and addresses, pool identity, value states; config, telemetry, the contract skeleton; test tooling (ADR-0016) | CS-006, CS-007, CS-008, CS-009 | — | NFR-020, NFR-060, NFR-082 | Property tests pass at the coverage floors; PR #22 merged after the owner's review |
| [WP-02](WP-02-database.md) Database | Load | Migrations of `network`, `dex`, `asset`, `market`, `account`, `execution`, `system`, `audit`; roles, grants, row-level security | CS-012 | WP-01 | NFR-015, NFR-020, NFR-040 | Security checks S1 to S10 pass in CI; a migration runs beside the previous image |
| [WP-03](WP-03-chain-transport.md) Chain transport | Extract | Robinhood's probe; tiers dRPC, Alchemy, free, official; planner, Multicall coalescer, breakers, meter | CS-010, DI-002 | WP-01 | NFR-005, NFR-011, NFR-013, NFR-070 | Probe report committed; fault-injection tests; every call counted by chain, provider, method and path |
| [WP-04](WP-04-protocol-adapters.md) Protocol adapters | Transform | Uniswap v3 and v4 decoders, position math, hook registry | CS-011 | WP-01 | FR-053, NFR-021 | Golden vectors equal the contracts to the wei; hooked pools fail closed |
| [WP-05](WP-05-indexer-tail.md) Indexer tail | Extract | Registry scan from the deployment blocks with factory verification; the tail's cursor, reorgs and halt; dirty marking and activity class | CS-004 | WP-03, WP-04 | FR-007, NFR-011, NFR-015, NFR-016 | Fork and fault tests; a 24-hour live run with head lag within tolerance and no lost or doubled event |
| [WP-06](WP-06-transform.md) Transform | Transform | Orientation, USD by reference routes, candles valued per swap, windows 5m to 1d, cards with `sources` and `gaps` | CS-013 | WP-05 | FR-001, FR-008, FR-021, FR-022, FR-121, NFR-022 | Price tests on recorded routes; candles equal a replay of the same swaps |
| [WP-07](WP-07-refresh-and-load.md) Refresh and load | Load | Dirty-pool reads within the activity bounds, latest state and deltas in Redis, the outbox | CS-003, CS-004 | WP-02, WP-06 | FR-023, FR-024, NFR-004, NFR-016 | Freshness metric within each class's bound; a delta leaves the api within 500 ms |
| [WP-08](WP-08-reads-and-live.md) Reads and live | Serve | `/v1/pools`, pool, `/candles`, `/depth`, `/v1/quotes`, `/v1/chains`, `/v1/live` | CS-002, CS-009 | WP-07 | FR-001, FR-020, FR-024, FR-047, NFR-001, NFR-004, NFR-007, NFR-008 | Contract tests; every field read back as the `api` role is ok, stale or unavailable with its reason (G-16) |
| [WP-09](WP-09-session-and-wallet.md) Session and wallet | Serve | `POST /v1/session` with Privy and Turnstile, `GET /v1/me`, wallet creation | CS-002, CS-016, DI-001, DI-003 | WP-01, WP-02 | FR-080, FR-085, NFR-030, NFR-032 | Auth and row-level security tests; a signed-in user sees only their own rows |
| [WP-10](WP-10-operations.md) Operations | Serve | `POST /v1/operations` for zap in, close and swap, `/confirm`, status; nonces, simulation, fan-out to Robinhood's sequencer | CS-002, CS-015 | WP-04, WP-08, WP-09 | FR-040, FR-041, FR-044, FR-047, FR-050, FR-051, FR-053, FR-082, NFR-023, NFR-024, NFR-031 | Fork tests per kind; crash and timeout tests; one small real operation on Robinhood, finalized |
| [WP-11](WP-11-positions.md) Positions | Transform, Serve | `GET /v1/me/positions?status=open`: value and range from events, fees from one shared read | CS-002, CS-013 | WP-06, WP-08 | FR-060, NFR-021 | Hourly check against the contracts; one viewer and many viewers cost the same calls |
| [WP-12](WP-12-web-move-in.md) Web move-in | Render | invictus-web moved in (ADR-0121) on the routes of ADR-0183, the oRPC client, the WebSocket and RFC 9457 errors; Discover, Workstation, Positions, the operation tray, the menu, explorer links | CS-001, CS-018 | WP-08 to WP-11 | FR-001, FR-020 to FR-024, FR-029, FR-121, FR-123, FR-127, NFR-002, NFR-003, NFR-043, NFR-050 to NFR-054 | Playwright at three widths with axe; US-003 and US-005 pass on the slice |
| [WP-13](WP-13-slice-gate.md) Slice gate | All | Deployment to the Droplet, the read-back of every route (G-16), the cost against the model (ADR-0090) | CS-008, DI-010 | WP-12 | NFR-010, NFR-014, NFR-033, NFR-065, NFR-070, NFR-071 | A release issue with each command and its output; the owner opens the slice and verifies it |

## 0.2: read-only terminal on seven chains

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-14](WP-14-evm-chains.md) EVM chains | Extract | Probes, registry and tails for Ethereum, BSC, Base, Arc and HyperEVM | CS-004, CS-010, CS-011 | WP-13 | FR-120 | Each chain's 24-hour run within its head-lag tolerance; cost per chain against the model |
| [WP-15](WP-15-solana.md) Solana | Extract | Triton probe and failover drill (G-15), Meteora DLMM decoder, the gRPC tail and its degraded mode | CS-004, CS-010, CS-011 | WP-13 | FR-120 | Probe report; swaps match a replay of the same slots; failover to Helius measured |
| [WP-16](WP-16-discover-complete.md) Discover complete | Serve, Render | Tabs and filters, screener metrics, all chains, tags, facets, search with pasted links, watchlist, token page | CS-001, CS-002, CS-013 | WP-14 | FR-002, FR-003, FR-004, FR-005, FR-006, FR-009, FR-010 | US-001 and US-002 pass |
| [WP-17](WP-17-pool-analysis.md) Pool analysis | Serve, Render | `/swaps` with distinct traders, `/history`, analytics and range estimates in the browser, pool history on open | CS-001, CS-002, CS-003 | WP-14 | FR-025, FR-026, FR-027 | US-003 passes on every chain |
| [WP-18](WP-18-status-and-providers.md) Status and providers | Extract, Serve | `/v1/chains` for every chain with gas in USD; the paid market-data plan (G-14) and its attribution | CS-002, CS-014, DI-005, DI-006 | WP-14 | FR-122 | Provider figures show their source; budget alerts at 50, 80 and 100% |
| [WP-19](WP-19-ranking-and-scoring.md) Ranking and scoring | Transform | Calibration of ADR-0181 (G-13); security grade, organic and trending scores; `min_organic` | CS-003, CS-013 | WP-16 | FR-002 | ADR-0181 accepted with its weights; a list's order explained by stored signals |

## 0.3: my account

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-20](WP-20-wallet-history.md) Wallet history | Extract, Transform | Backfill on import, positions closed elsewhere valued at historical prices, cost-basis corrections | CS-003, CS-013 | WP-14 | FR-070, FR-071 | US-009 passes; ledger results split exactly into fees, price effect and costs |
| [WP-21](WP-21-position-detail.md) Position detail | Serve, Render | `/v1/me/positions/{id}`: timeline, result against holding, live result, range on the chart, replay | CS-001, CS-002, CS-013 | WP-20 | FR-028, FR-061, FR-062, FR-063, FR-072 | US-008 passes |
| [WP-22](WP-22-portfolio.md) Portfolio | Serve, Render | `/v1/me/portfolio`, `/daily`, performance by token, pair and pool, display currency, CSV as data requests, the activity log | CS-001, CS-002, CS-003 | WP-20 | FR-064, FR-065, FR-067, FR-068, FR-069, FR-093 | US-009 passes; CSV matches the screens |
| [WP-23](WP-23-wallets-and-sessions.md) Wallets and sessions | Serve, Render | Balances canonical and bridged, Receive, sessions, multi-factor step-up | CS-001, CS-002, CS-016 | WP-09 | FR-066, FR-083, FR-084, FR-088 | US-004 and US-007 pass |

## 0.4: money

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-24](WP-24-liquidity-actions.md) Liquidity actions | Serve | Single-sided, add, collect one or all, rebalance, close all; honeypot blocks and warnings | CS-002, CS-015 | WP-10, WP-14 | FR-042, FR-043, FR-044, FR-045, FR-046, FR-048 | Fork tests per kind and chain; US-006 passes |
| [WP-25](WP-25-wallet-actions.md) Wallet actions | Serve, Render | Send, transfer, distribute, consolidate, approvals, import, key export, several wallets, wallet sign-in | CS-001, CS-002, CS-015, CS-016 | WP-23 | FR-049, FR-080, FR-085, FR-086, FR-087, FR-089, FR-090 | US-010 passes; step-up on every sensitive action |
| [WP-26](WP-26-settings.md) Settings | Serve, Render | The five sections through `PATCH /v1/me` | CS-001, CS-002 | WP-09 | FR-092 | Every setting changes the review it governs |

## 0.5: away from the terminal

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-27](WP-27-alerts.md) Alerts | Transform, Serve | Rules, evaluation on tail events, offline delivery, inbox, digest, quiet hours | CS-002, CS-003 | WP-21 | FR-100, FR-101, FR-102, FR-103 | US-011 passes with the user offline |
| [WP-28](WP-28-telegram.md) Telegram | Render | Commands and the delivery routes | CS-005, DI-004 | WP-27 | FR-106 | Every command answers for the linked user only |
| [WP-29](WP-29-share-cards.md) Share cards | Render | Shared cards frozen when shared, a server-rendered preview image, replays drawn in the browser | CS-001, CS-002 | WP-21 | FR-104, FR-105 | US-012 passes; no address on any card |

## 1.0: public launch

| Work package | Stage | Builds | Components | Needs | Delivers | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| [WP-30](WP-30-fees-and-rewards.md) Fees and rewards | Serve | Fees charged once, referrals, tiers and cashback, points, quests, claims, leaderboard; on after legal (G-07) | CS-002, CS-003, CS-015 | WP-24 | FR-052, FR-111, FR-112, FR-113, NFR-023 | US-013 passes; NFR-023 to the last unit |
| [WP-31](WP-31-admin-app.md) Admin app | Serve, Render | Access gate, fees and exemptions, claims, token lists, hook review | CS-017 | WP-30 | FR-110, FR-115 | US-015 passes on the tailnet only |
| [WP-32](WP-32-compliance-and-first-run.md) Compliance and first run | Serve, Render | Sanctions, privacy requests, legal pages, `security.txt`, the first-run flow | CS-001, CS-002, CS-003 | WP-23 | FR-081, FR-095, FR-114, FR-125, FR-128, NFR-041 | US-004 and US-014 pass |
| [WP-33](WP-33-bridge.md) Bridge | Serve | Bridging through the providers of DI-007 | CS-002, CS-014, CS-015 | WP-25 | FR-091 | A bridge operation reaches finality on both chains |
| [WP-34](WP-34-protocol-breadth.md) Protocol breadth | Extract, Transform | Every deployment of ADR-0099 | CS-004, CS-011 | WP-15 | FR-124 | Golden vectors per variant; positions exact per family |
| [WP-35](WP-35-launch-readiness.md) Launch readiness | All | Load and soak, failure drills, restore drill, budget alerts, incident drill | CS-008, DI-010 | WP-31 to WP-34 | NFR-006, NFR-012, NFR-013, NFR-042, NFR-072 | Each drill's report; twice the expected peak held for 24 hours |

## After 1.0

Each enters a milestone plan when its milestone starts.

| Milestone | Requirements |
| --- | --- |
| 1.1 | FR-054 automation, FR-094 own RPC endpoint |
| 1.2 | FR-030 compare and backtest, FR-117 and FR-118 copy trading (US-016) |
| 1.3 | FR-011 saved views, FR-073 watch-only and tax formats, FR-096 command palette |
| 1.3 to 1.5 | FR-097 personal API keys and teams |
| 1.4 | FR-116 agents |
| 1.5 | FR-107 Telegram Mini App |
| 1.6 | FR-055 protocol incentives |

## Open inputs that gate work

| Gap | Gates |
| --- | --- |
| G-07 legal reading | WP-30 and the public ranking |
| G-08 provider terms | WP-18, WP-33 |
| G-10 chain measurements | The actions each measurement gates, fail closed until then |
| G-13 scoring calibration | WP-19 |
| G-14 market-data plan | WP-18 |
| G-15 Triton probe | WP-15 |
| G-16 read-back per route | WP-13 |
