# Architecture

How INVICTUS fits together. This is a map: every rule on it is an ADR in [docs/decisions](docs/decisions/README.md),
and what the system must do is in [docs/requirements](docs/requirements/README.md). Each diagram's source is a `.mmd`
file in [docs/design/diagrams](docs/design/diagrams); edit the source, then run `pnpm run sync:diagrams` (ADR-0160).

## Context

<!-- diagram: context -->
```mermaid
%% System context (C4 level 1): who uses INVICTUS and what it depends on. ADR-0033, ADR-0123, ADR-0149.
flowchart LR
  lp([LP in a browser])
  tgUser([LP on Telegram])
  maint([Maintainer])
  invictus[INVICTUS]
  privy[(Privy: identity, embedded wallets)]
  chains[(Seven chains, through RPC providers)]
  third[(Third parties: market data, security, routing, bridging)]
  telegramApi[(Telegram Bot API)]
  ops[(Grafana Cloud, Sentry, PostHog)]
  lp -->|HTTPS and WebSocket, through Cloudflare| invictus
  lp -->|sign-in, signing| privy
  tgUser --> telegramApi --> invictus
  maint -->|admin app, Tailscale only| invictus
  invictus --> privy
  invictus -->|JSON-RPC, streams| chains
  invictus --> third
  invictus -->|telemetry, errors, consented analytics| ops
```

Six apps run from one image, each as a role on one server (ADR-0064), behind Cloudflare and Caddy (ADR-0033,
ADR-0062). The browser talks only to the api and to Privy (ADR-0123); no browser code reaches an RPC endpoint or a third
party.

<!-- diagram: containers -->
```mermaid
%% Containers (C4 level 2): the processes and stores on the one server. ADR-0062, ADR-0064, ADR-0158.
flowchart TB
  cf[Cloudflare] --> caddy
  subgraph droplet[DigitalOcean Droplet, SGP1]
    caddy[Caddy: TLS from Cloudflare only]
    web[web: Next.js]
    api[api: Fastify, oRPC, WebSocket]
    worker[worker: BullMQ jobs]
    indexer[indexer: one tail per chain]
    telegram[telegram: grammY]
    admin[admin: tailnet only]
    bouncer[PgBouncer]
    pg[(Postgres 18 + TimescaleDB)]
    cache[(Cache Redis: state per topic, pub/sub)]
    queue[(Queue Redis: BullMQ)]
    registry[(Image registry)]
  end
  caddy --> web
  caddy --> api
  web --> api
  telegram --> api
  admin --> bouncer
  api --> bouncer
  worker --> bouncer
  indexer --> bouncer
  bouncer --> pg
  api <--> cache
  worker --> cache
  indexer --> cache
  api --> queue
  worker <--> queue
```

## Apps and packages

| App | Does |
| --- | --- |
| `web` | Next.js workstation; public pages rendered on the server, signed-in screens in the browser (ADR-0120, ADR-0122) |
| `api` | oRPC procedures, the live WebSocket, auth, operations (ADR-0044, ADR-0158) |
| `worker` | Queue jobs: wallet backfill, pool history, enrichment, transaction status, outbox dispatch, deliveries (ADR-0049) |
| `indexer` | Follows each chain's head for the pools in scope: cursor, gaps, reorgs, candles at ingest (ADR-0094) |
| `telegram` | A keyless client of the api that pulls its deliveries (ADR-0149) |
| `admin` | The admin API and its screens, on the tailnet only; maintainers are not user accounts (ADR-0173) |

Packages are layered (ADR-0174): `core` (math, units, identity) at the bottom; `config`, `observability`,
`contracts` (wire schemas) and `ui` (components shared by `web` and `admin`) beside it; `chains` (transport),
`protocols` (adapters and position math), `db`, `data`, `providers`, `transactions` and `wallets` above. `web`
imports only `contracts`, `core` and `ui`; only `api` imports `wallets`. dependency-cruiser enforces this (ADR-0011).

<!-- diagram: packages -->
```mermaid
%% Workspace layers and the import rules dependency-cruiser enforces. ADR-0174, ADR-0011.
flowchart BT
  subgraph base[Base: imports nothing from the workspace]
    core[core: math, units, identity]
  end
  subgraph beside[Beside core]
    config[config]
    observability[observability]
    contracts[contracts: wire schemas]
    ui[ui: components shared by web and admin]
  end
  subgraph domain[Domain]
    chains[chains: RPC transport]
    protocols[protocols: adapters, position math]
    db[db: Kysely, migrations, outbox]
    data[data: registry, prices, candles]
    providers[providers: third-party clients]
    transactions[transactions: build, simulate, nonce, send]
  end
  subgraph signing[Signing authority]
    wallets[wallets: Privy server SDK]
  end
  subgraph apps[Apps: never import each other]
    web[web]
    api[api]
    worker[worker]
    indexer[indexer]
    telegram[telegram]
    admin[admin: tailnet only]
  end
  beside --> base
  domain --> beside
  signing --> beside
  web -->|only contracts, core and ui| contracts
  web --> ui
  admin --> ui
  admin -->|db and data, never transactions| db
  api -->|the only importer of wallets| wallets
  api --> domain
  worker --> domain
  indexer --> domain
  telegram --> contracts
```

## Data flow

<!-- diagram: data-flow -->
```mermaid
%% Chain data from ingestion to the browser. ADR-0050, ADR-0094, ADR-0158, ADR-0159.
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

- Chains are indexed selectively through nine data paths (ADR-0091). Each EVM chain is followed by `newHeads` or a
  range poll (ADR-0093); Solana by Triton's gRPC transaction stream (ADR-0182).
- A pool's chain figures are read again only after it has an event, within a bound set by its activity: the next
  block when busy, 15 s when active, 120 s when slow; attention decides what is pushed and when providers are asked
  (ADR-0180).
- Reads go through one transport that plans, coalesces into Multicall, routes across provider tiers (dRPC then
  Alchemy on EVM, Triton then Helius on Solana) and breaks circuits (ADR-0182, ADR-0087), pinned to a block and proven
  by its timestamp (ADR-0088).
- What the chain carries is the record; providers fill only market cap, supply, security and logos, each with its
  source (ADR-0177). USD candles are valued swap by swap at ingest (ADR-0178).
- A tail writes its events, candles and stats with its cursor in one transaction (ADR-0094) and rolls back above the
  safe head on a reorg (ADR-0095). Raw events stay 30 days; candles of an hour or more stay (ADR-0097).
- After each commit, the producer writes the topic's latest state to Redis and publishes the delta; every api process
  fans it out (ADR-0158). Hot data is read from the api's memory, warm data from Redis, cooling and cold data from
  Postgres through Redis (ADR-0159). Postgres stays the source of truth and rebuilds Redis.
- Positions are computed from pool events and one shared pool read per block (ADR-0102); prices come from reference
  routes (ADR-0105); every value carries its state (ADR-0024).
- Live data reaches the browser as a snapshot and deltas per topic into its query cache (ADR-0128).

The live update, the read path by tier, the refresh by activity, a search, a chain's tail and an operation's states
are traced step by step in [docs/design/data-flow.md](docs/design/data-flow.md).

The api serves 53 routes over few resources, with options as parameters and every on-chain action as one operation
(ADR-0183); a screen opens with at most three calls. They are listed in [docs/design/api.md](docs/design/api.md).

## An operation

<!-- diagram: operation -->
```mermaid
%% An operation from request to finality. ADR-0111 to ADR-0117, ADR-0179, ADR-0183.
sequenceDiagram
  participant B as Browser
  participant A as api
  participant P as Privy wallet
  participant C as Chain
  B->>A: POST /v1/operations (kind, inputs, idempotency key)
  A->>A: create the operation id, reserve chain, address and nonce (ADR-0114, ADR-0117)
  A->>A: build, decode, validate, simulate from fresh state (ADR-0112)
  A-->>B: review: amounts, fees, gas, route, private or public
  B->>P: one confirmation, then sign each transaction (ADR-0111)
  P-->>B: signed bytes
  B->>A: POST /v1/operations/{id}/confirm with the signed bytes
  A->>A: store the bytes and hash before the first broadcast (ADR-0117)
  A->>C: fan out the same bytes, privately where possible (ADR-0179)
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
| Browser → api | Privy JWT on every request, CORS and Origin checks, strict schemas, step-up for sensitive actions (ADR-0029, ADR-0165, ADR-0034, ADR-0035) |
| api → database | A role per component and row-level security (ADR-0037) |
| Server → RPC and third parties | The transport's tiers and probes; the guarded fetch for any URL INVICTUS does not control (ADR-0036, ADR-0182) |
| Maintainer → server and admin app | Tailscale only, a passkey per action, audit log (ADR-0040, ADR-0081, ADR-0173) |

<!-- diagram: trust-boundaries -->
```mermaid
%% Trust zones and the boundaries between them; labels name the sections of docs/security/threat-model.md. ADR-0032.
flowchart LR
  subgraph internet[Internet: untrusted]
    browser([Browser])
    tgUser([Telegram])
  end
  subgraph edge[Cloudflare]
    waf[WAF, Turnstile, rate limits]
  end
  subgraph server[Server: trusted]
    api[api]
    web[web]
    worker[worker]
    indexer[indexer]
    tgApp[telegram app: no keys, no database]
    adminApp[admin app: tailnet only]
    stores[(Postgres, Redis: internal network only)]
  end
  subgraph external[Providers: verified, not trusted]
    rpc[(RPC providers)]
    third[(Third parties)]
    privy[(Privy)]
  end
  maint([Maintainer]) -->|Maintainers: Tailscale, keys| server
  maint -->|Maintainers: tailnet identity, passkey per action| adminApp
  browser -->|TLS| waf -->|Internet → Cloudflare → origin: origin pulls, port 443| web
  waf -->|Browser → api: JWT, schemas, CORS| api
  tgUser --> tgApp -->|Telegram: service credential + linked id| api
  api -->|role per component, row-level security, ADR-0037| stores
  worker --> stores
  adminApp -->|role admin: its tables, support views| stores
  indexer --> stores
  indexer -->|Server → RPC providers and third parties: pinned reads| rpc
  worker -->|Server → RPC providers and third parties: guarded fetch| third
  api --> privy
```

Each boundary's threats are in [docs/security/threat-model.md](docs/security/threat-model.md).

## Deployment

One DigitalOcean Droplet in Singapore runs Postgres, PgBouncer, the cache and queue Redis, the registry, Caddy and the
six roles (ADR-0062). An approved image is deployed by digest over Tailscale, migrations first, api and web blue-green
(ADR-0067, ADR-0071). Backups go to Backblaze B2 (ADR-0073); telemetry to Grafana Cloud and Sentry (ADR-0074). Locally,
Compose runs the same infrastructure with mainnet forks (ADR-0066).

<!-- diagram: deployment -->
```mermaid
%% From an approved image to production, and where data leaves the server. ADR-0067, ADR-0069 to ADR-0074.
flowchart LR
  subgraph github[GitHub]
    ci[CI on the pull request] --> merge[Squash merge to main]
    merge --> build[Build one image, SBOM, provenance]
    build --> approve{Maintainer approves the environment}
  end
  approve -->|deploy workflow over Tailscale and SSH| droplet
  subgraph droplet[Droplet]
    registry[(Registry)] --> migrate[migrate role, to completion]
    migrate --> bg[api and web blue-green; worker, indexer, telegram, admin restart]
    bg --> smoke{Health and smoke tests pass?}
  end
  build -->|push by digest| registry
  smoke -->|no| rollback[Previous digest]
  smoke -->|yes| tag[Tag vX.Y.Z on main]
  droplet -->|pgBackRest WAL and backups, encrypted| b2[(Backblaze B2)]
  droplet -->|OTLP, errors| obs[(Grafana Cloud, Sentry)]
  obs -->|alerts| tgm([Maintainers on Telegram])
```
