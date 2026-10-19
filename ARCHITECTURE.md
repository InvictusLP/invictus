# Architecture

How INVICTUS fits together. This is a map: every rule on it is an ADR in [docs/decisions](docs/decisions/README.md),
and what the system must do is in [docs/requirements](docs/requirements/README.md).

## Context

```mermaid
flowchart LR
  user([LP in a browser]) --> cf[Cloudflare: DNS, WAF, Turnstile]
  tg([LP on Telegram]) --> telegram
  cf --> caddy[Caddy on the server]
  caddy --> web[web: Next.js]
  caddy --> api[api: Fastify + oRPC + WebSocket]
  web --> api
  telegram[telegram app] --> api
  api --> privy[(Privy: identity, embedded wallets)]
  web --> privy
  indexer[indexer: one tail per chain] --> rpc[(RPC tiers: dRPC, Alchemy, Helius, Triton, free, official)]
  worker[worker: jobs] --> rpc
  worker --> third[(Third parties: market data, security, routing, bridging)]
  api --> rpc
  api --> redis[(Redis: cache, pub/sub, queue)]
  indexer --> redis
  worker --> redis
```

Five apps run from one image, each as a role on one server (ADR-0064), behind Cloudflare and Caddy (ADR-0033,
ADR-0062). The browser talks only to the api and to Privy (ADR-0123); no browser code reaches an RPC endpoint or a third
party.

## Apps and packages

| App | Does |
| --- | --- |
| `web` | Next.js workstation; public pages rendered on the server, signed-in screens in the browser (ADR-0120, ADR-0122) |
| `api` | oRPC procedures, the live WebSocket, auth, operations, the admin API (ADR-0044, ADR-0158, ADR-0148) |
| `worker` | Queue jobs: wallet backfill, pool history, enrichment, transaction status, outbox dispatch, deliveries (ADR-0049) |
| `indexer` | Follows each chain's head for the pools in scope: cursor, gaps, reorgs, candles at ingest (ADR-0094) |
| `telegram` | A keyless client of the api that pulls its deliveries (ADR-0149) |

Packages are layered (ADR-0005): `core` (math, units, identity) at the bottom; `config`, `observability` and
`contracts` (wire schemas) beside it; `chains` (transport), `protocols` (adapters and position math), `db`, `data`,
`providers`, `transactions` and `wallets` above. `web` imports only `contracts` and `core`; only `api` imports
`wallets`. dependency-cruiser enforces this (ADR-0011).

## Data flow

```mermaid
flowchart LR
  chain[(Chains)] -->|logs, heads, Solana stream| indexer
  indexer -->|events, candles, stats and cursor in one transaction| pg[(Postgres and TimescaleDB)]
  indexer -->|latest state and delta per topic| redis[(Cache Redis)]
  worker -->|warm state, after commit| redis
  pg -->|outbox| queue[(Queue Redis: BullMQ)]
  queue --> worker
  worker --> pg
  redis -->|pub/sub deltas, snapshots| api
  pg -->|cooling and cold reads| api
  api -->|snapshot and deltas per topic| ws([one WebSocket per tab])
```

- Chains are indexed selectively through nine data paths (ADR-0091), refreshed by read temperature (ADR-0092). Each
  EVM chain is followed by `newHeads` or a range poll (ADR-0093); Solana by a transaction stream (ADR-0096).
- Reads go through one transport that plans, coalesces into Multicall, routes across provider tiers and breaks circuits
  (ADR-0086, ADR-0087), pinned to a block and proven by its timestamp (ADR-0088).
- A tail writes its events, candles and stats with its cursor in one transaction (ADR-0094) and rolls back above the
  safe head on a reorg (ADR-0095). Raw events stay 30 days; candles of an hour or more stay (ADR-0097).
- After each commit, the producer writes the topic's latest state to Redis and publishes the delta; every api process
  fans it out (ADR-0158). Hot data is read from the api's memory, warm data from Redis, cooling and cold data from
  Postgres through Redis (ADR-0159). Postgres stays the source of truth and rebuilds Redis.
- Positions are computed from pool events and one shared pool read per block (ADR-0102); prices come from reference
  routes (ADR-0105); every value carries its state (ADR-0024).
- Live data reaches the browser as a snapshot and deltas per topic into its query cache (ADR-0128).

## An operation

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as api
  participant P as Privy wallet
  participant C as Chain
  B->>A: request (kind, inputs, idempotency key)
  A->>A: build, decode, validate, simulate at latest block (ADR-0112)
  A-->>B: review: amounts, fees, gas, route, private or public
  B->>P: one confirmation, then sign each transaction (ADR-0111)
  P-->>B: signed bytes
  B->>A: signed bytes
  A->>A: store bytes and hash, reserve nonce (ADR-0114, ADR-0117)
  A->>C: fan out, privately where possible (ADR-0116)
  A->>C: follow status by the chain's finality signals (ADR-0113)
  A-->>B: status over the WebSocket
```

INVICTUS holds no user key and no authorization key (ADR-0026, ADR-0111); a linked wallet signs and sends itself.
Fees are steps or route fees shown in the review (ADR-0142). An action is enabled per chain and protocol only after a
recorded full cycle (ADR-0118).

## Trust boundaries

| Boundary | Guarded by |
| --- | --- |
| Internet → Cloudflare → origin | WAF, Turnstile, rate limits, authenticated origin pulls, port 443 from Cloudflare only (ADR-0033, ADR-0040) |
| Browser → api | Privy JWT on every request, CORS and Origin checks, strict schemas, step-up for sensitive actions (ADR-0029, ADR-0030, ADR-0034, ADR-0035) |
| api → database | A role per component and row-level security (ADR-0037) |
| Server → RPC and third parties | The transport's tiers and probes; the guarded fetch for any URL INVICTUS does not control (ADR-0036, ADR-0086) |
| Maintainer → server and admin API | Tailscale, keys, step-up, audit log (ADR-0040, ADR-0081, ADR-0148) |

Each boundary's threats are in [docs/security/threat-model.md](docs/security/threat-model.md).

## Deployment

One DigitalOcean Droplet in Singapore runs Postgres, PgBouncer, the cache and queue Redis, the registry, Caddy and the
five roles (ADR-0062). An approved image is deployed by digest over Tailscale, migrations first, api and web blue-green
(ADR-0067, ADR-0071). Backups go to Backblaze B2 (ADR-0073); telemetry to Grafana Cloud and Sentry (ADR-0074). Locally,
Compose runs the same infrastructure with mainnet forks (ADR-0066).
