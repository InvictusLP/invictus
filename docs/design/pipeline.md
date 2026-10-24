# Pipeline

How a figure travels from a chain to a screen: what is extracted, how it is transformed, where it is loaded, which
route serves it and which screen renders it. [data-flow.md](data-flow.md) traces the moving parts step by step;
[api.md](api.md) lists the routes; [the delivery plan](../plan/README.md) says which work package builds each stage.

<!-- diagram: pipeline -->
```mermaid
%% The pipeline end to end, by stage, with the work packages that build each. ADR-0091, ADR-0177, ADR-0180, ADR-0183.
flowchart LR
  subgraph extract[Extract]
    tail[P1 live tail: logs, heads, Solana stream]
    reads[P2 reads at head: one Multicall per chain]
    backfill[P3 wallet backfill, P5 pool history]
    ref[P6 reference: creation, metadata, launchpads]
    ext[P7 providers: market cap, security, routing]
  end
  subgraph transform[Transform]
    decode[Decode per protocol adapter]
    orient[Orient the pair, value in USD per swap]
    roll[Candles, windows, cards, positions, ledger]
    score[Activity class, scores, sources and gaps]
  end
  subgraph load[Load]
    pg[(Postgres and TimescaleDB)]
    redis[(Cache Redis: latest state, pub/sub)]
  end
  subgraph serve[Serve]
    api[api: 53 routes and one WebSocket]
  end
  subgraph render[Render]
    web[web: Discover, Workstation, Positions, Portfolio]
    tg[telegram]
  end
  tail & backfill --> decode --> orient --> roll --> score
  reads --> roll
  ref & ext --> score
  score --> pg & redis
  pg & redis --> api
  api --> web & tg
```

## Stages

| Stage | What happens | Components | Rules |
| --- | --- | --- | --- |
| Extract | The tail reads every event of the pools in scope; reads at head fetch what events do not carry; backfills, references and providers fill the rest | indexer, worker, chains, providers | ADR-0091, ADR-0093 to ADR-0096, ADR-0182 |
| Transform | Events are decoded by their protocol's adapter, pairs oriented once, each swap valued in USD at its own moment, then rolled into candles, windows, cards, positions and the ledger; each figure gets its state, source and activity class | indexer, data, protocols | ADR-0097, ADR-0102, ADR-0104, ADR-0105, ADR-0177, ADR-0178, ADR-0180 |
| Load | Events, candles and stats are written with the cursor in one transaction; the latest state of each topic goes to the cache Redis with its revision and a delta on pub/sub | indexer, worker, db | ADR-0094, ADR-0158, ADR-0175 |
| Serve | The api answers from memory, Redis or Postgres by tier, and pushes deltas over one WebSocket per tab | api, contracts | ADR-0159, ADR-0183 |
| Render | The web app and the telegram app show every value with its state; a missing value is never zero | web, telegram, ui | ADR-0024, ADR-0128, FR-121 |

## The data paths

| Path | Extract | Transform | Load | Refresh | Served by |
| --- | --- | --- | --- | --- | --- |
| P1 live tail | `eth_getLogs` per block or range, `newHeads`; Triton gRPC on Solana | Decode, orient, value per swap, roll up | `swaps`, `candles_ltf`, `candles_htf`, `pool_windows`, `pool_cards`, position events | Every event | `/v1/pools`, pool routes, `/v1/live` |
| P2 reads at head | One Multicall per chain: reserves, balances, ticks or bins, fee growth | TVL in USD, depth, fees owed | `pool_state`, `pool_depth`, `position_values`, `balances` | Dirty pools within their activity bound (ADR-0180) | Pool routes, `/v1/me/*` |
| P3 wallet backfill | Position manager logs and receipts of a wallet | Positions, ledger entries, exits at historical prices | `positions`, `ledger`, `days` | On import, then from the tail | `/v1/me/positions`, `/v1/me/portfolio` |
| P4 hot session | P1 deltas in the api's memory | Forming candle, last 50 swaps, alert evaluation | Memory | Every swap | `/v1/live` |
| P5 pool history | Logs of one pool by address, up to seven days | The same rollups as P1 | Candles, windows | When a pool opens | `…/candles`, `…/history` |
| P6 reference | Creation events, metadata calls, launchpad registries | Trust tier, issuance, tags | `tokens`, `pools`, `launchpads`, `tags` | Once, then on change | `/v1/pools`, `/v1/tokens/*` |
| P7 providers | Market data, security, routing, bridges within their terms | Supply × our price; verdict beside our simulation | `prices`, `risks`, `sources` on cards and windows | By attention tier | `/v1/pools`, `/v1/tokens/*`, `/v1/quotes` |
| P8 operations | Receipts, heads, signature statuses | Status by the chain's finality signals | `execution.operations`, `attempts` | Every block until final | `/v1/operations/*`, `/v1/live` |
| P9 app ledger | Written by the app | Totals, tiers, ranks | `reward.*`, `alert.*`, `account.*` | When written | `/v1/me/*`, `/v1/leaderboard` |

## Every figure on a screen

| Screen | Figure | Extract | Transform and load | Route | Refresh |
| --- | --- | --- | --- | --- | --- |
| Discover, pool | Price and its change | P1 Swap price | Oriented, USD by reference routes; `pool_cards` | `/v1/pools`, pool | Busy every block, active 15 s, slow 120 s |
| Discover, pool | TVL | P2 balances or reserves | × USD price; `pool_state`, `pool_windows` | `/v1/pools`, pool | Dirty pools within their bound |
| Discover, pool | Volume, fees, swaps per window | P1 swaps | Valued per swap; `pool_windows` 5m to 1d with the window before | `/v1/pools`, pool | Every swap |
| Discover | Fee APR, volume to TVL, volatility, trend | Derived | `pool_windows` | `/v1/pools` | With its window |
| Discover | Market cap, FDV | P7 supply | × our USD price; `pool_cards` with `sources` | `/v1/pools`, token | Hot 1 min, warm 15 min, cooling 6 h, cold daily |
| Discover | Age | P6 creation event | `pools`, `tokens` | `/v1/pools` | Once |
| Discover | Top, Trending, New order | Derived | Security grade, organic and trending scores in `pool_windows` (ADR-0181, Proposed) | `/v1/pools?tab=` | With its window |
| Discover | Filter counts | P6 registry | `directory_counts` | `/v1/pools?include=facets` | 1 min |
| Workstation | Candles, USD mode | P1, P5 | `candles_ltf`, `candles_htf` with `usd_coverage` | `…/candles` | Bucket close; forming candle live |
| Workstation | Depth | P2 ticks or bins | `pool_depth` | `…/depth` | On Mint or Burn |
| Workstation | Recent swaps, distinct traders | P1 swaps, receipts | `swaps`; traders as a range (ADR-0103) | `…/swaps`, live | Every swap |
| Workstation | Analytics, range estimate | P1, P5 | `pool_windows`, `pool_days`; computed in the browser | `…/history`, `…/candles` | Daily |
| Workstation | Quote and review | P0: local math, simulation, aggregator | Not stored | `/v1/quotes`, `/v1/operations` | On the pool's swaps, 2–15 s; signed within 20 s (ADR-0189) |
| Token | Facts, security | P6 metadata, P7 verdicts, own simulation | `tokens`, `risks` with source | `/v1/tokens/*` | Daily warm, before every trade |
| Positions | Value, range state | P1 swaps of the pool | `position_values` | `/v1/me/positions`, live | Every swap |
| Positions | Fees owed | P2 fee growth, one read per pool | `position_values` | `/v1/me/positions`, live | Every block while open, 1 min for alerts |
| Portfolio | Value, result, calendar | P3 ledger, P2 | `ledger`, `days` | `/v1/me/portfolio`, `/daily` | At most once a second while open; daily snapshot |
| Wallet | Balances | P2 Multicall, Transfer events | `balances` | `/v1/me/wallets` | Every Transfer |
| Operation tray | Status | P8 | `operations`, `attempts` | `/v1/operations/{id}`, live | Every block until final |
| Status panel | Head lag, source health, gas | Heads, probes, `eth_feeHistory` | `heads`, `rpc_health` | `/v1/chains` | 1 min, every block while a quote is open |
| Alerts, Telegram | Notifications | Evaluated on P1 events | `notifications`, `deliveries` | `/v1/me/inbox`, `/v1/telegram/deliveries` | Every swap, offline too |
| Rewards | Tier, points, referrals | P9 | `reward.totals`, `entries` | `/v1/me/rewards`, `/v1/leaderboard` | When an operation settles |
