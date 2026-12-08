# INVICTUS

A multichain terminal for liquidity providers: discover pools, analyze them and manage liquidity positions on
Ethereum, Base, BSC, Robinhood, Arc, HyperEVM and Solana.

INVICTUS holds no user key and signs nothing without the user's confirmation. Every transaction is decoded, validated
and simulated before it is offered for signing.

**Status:** in development, with no public deployment yet. The product live today is INVICTUS v1 at
[lpinvictus.com](https://lpinvictus.com), which this repository will replace. User documentation is at
[docs.lpinvictus.com](https://docs.lpinvictus.com).

## Architecture

The browser talks only to INVICTUS's own API. The indexer and the worker are the only processes that reach chains and
third parties; each table and each Redis key has exactly one writing process.

```mermaid
flowchart LR
  user([Browser]) -->|HTTPS, one WebSocket per tab| web[web<br/>static shells]
  web --> api[api]
  tg([Telegram]) -.-> telegram[telegram<br/>planned] -.-> api
  maint([Maintainers]) -.->|private network| console[console<br/>planned] -.-> api

  api -->|reads| pg[(Postgres<br/>+ TimescaleDB)]
  api <-->|live data, sessions| cache[(Cache Redis<br/>LRU)]

  chains([Seven chains]) -->|RPC, logs, slots| indexer
  indexer -->|swaps, candles, positions,<br/>pool state| pg
  indexer -->|publish live| cache

  providers([Price, metadata,<br/>history providers]) -->|guarded fetch| worker
  worker -->|jobs| queue[(Queue Redis<br/>BullMQ, AOF)]
  worker -->|prices, metadata, history| pg
  worker -->|publish live| cache

  collector[[OpenTelemetry<br/>Collector]] -->|OTLP| grafana([Grafana Cloud])
  api & indexer & worker -.->|traces, metrics, logs| collector
```

### How a swap reaches the screen

```mermaid
sequenceDiagram
  participant C as Chain
  participant I as indexer
  participant P as Postgres
  participant R as Cache Redis
  participant A as api
  participant B as Browser
  C->>I: new block (head follower, lease per chain)
  I->>I: link parent hash, decode swaps of verified pools
  I->>P: one transaction: swaps, candles, pool state, checkpoint
  I->>R: publish the batch after the commit
  R-->>A: live stream
  A-->>B: WebSocket delta
  Note over I,P: a reorg rolls the blocks back in one transaction<br/>and trims the stream above the fork point
```

### Workspaces

| Workspace | What it is | State |
| --- | --- | --- |
| `apps/web` | The terminal: Next.js exported as static shells, rendered on the client | built |
| `apps/api` | Every contract operation over HTTP, one live WebSocket per tab | built |
| `apps/indexer` | Follows each chain's head and writes swaps, candles, positions and pool state | built |
| `apps/worker` | Queue jobs and leased loops: provider reads, enrichment, history, backfills | built |
| `apps/telegram` | The Telegram bot, a client of the api | planned |
| `apps/console` | Maintainers' screens on the private network | planned |

Shared code has one owner per concern, and an app never imports an app:

```mermaid
flowchart BT
  core[core<br/>imports nothing]
  schemas[schemas<br/>wire shapes] --> core
  config[config<br/>settings, environment] --> schemas
  chains[chains<br/>chain access] --> core
  protocols[protocols<br/>decoding, pool math] --> core
  providers[providers<br/>third-party answers] --> schemas
  data[data<br/>registry, prices, candles] --> protocols
  data --> schemas
  db[db<br/>persistence, migrations]
  transactions[transactions<br/>decode, validate, simulate]
  wallets[wallets]
  observability[observability<br/>logs, traces, metrics]
  chains --> observability
  api[api] --> data & providers & wallets & config
  indexer[indexer] --> chains & data & db & providers
  worker[worker] --> chains & data & db & providers
  web[web] --> schemas
```

`pnpm run boundaries` holds the import graph and is the authority; the picture is a guide. The web imports only
`schemas`, `core` and `ui`. Each workspace has an `AGENTS.md` that says what it holds and its own rules; the
repository-wide rules are in [AGENTS.md](AGENTS.md) and bind people and agents alike.

## Quick start

Requirements: Node (version in `.nvmrc`), pnpm (version in `package.json`), Docker.

```sh
pnpm install                       # dependencies and git hooks
pnpm stack up -d --wait            # Postgres on 5442, queue Redis on 6389, cache Redis on 6390 (loopback, no passwords)
export DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus
pnpm --filter @invictus/db migrate # schema, roles and grants
cp apps/web/.env.example apps/web/.env.local   # mock mode on
pnpm --filter @invictus/web dev    # the web, at http://localhost:3000
```

`pnpm stack --profile apps up -d --wait` builds and runs the api, worker, indexer and web images against the local
stores; a profile named after one service starts only it and its stores. `pnpm stack down -v` removes the containers and
their volumes.

## Commands

```sh
pnpm lint            # Biome
pnpm format          # Biome, applying fixes
pnpm check-types     # TypeScript, per workspace
pnpm test            # Vitest; database tests start their own containers (Docker must run)
pnpm build
pnpm run boundaries  # import rules between workspaces
pnpm exec knip       # unused files, exports and dependencies
pnpm run lint:md     # markdownlint
```

The full list, including the `check:*` scripts, is in [AGENTS.md](AGENTS.md#commands).

## From a change to production

A pull request is checked once, locally, before it merges; CI then checks every merge to `main` and builds the images.

```mermaid
flowchart LR
  pr[Pull request] --> verify[Local verify gate<br/>lint, types, tests,<br/>boundaries, knip, audit,<br/>licences, secrets, compose]
  verify -->|no open thread| merge[Squash merge<br/>to main]
  merge --> ci[CI on GitHub Actions<br/>what changed since the<br/>last green run, cached]
  ci --> img[Image per changed app<br/>build, scan, SBOM,<br/>cosign signature]
  img --> ghcr[(GHCR<br/>by digest)]
  tag([v* tag]) -.->|every package and image| ci
  ghcr --> deploy[deploy.sh<br/>verifies the signature,<br/>keeps the previous digests]
  deploy --> prod[Production]
  deploy -.->|--rollback| prev[Previous digests]
```

- **CI** runs on every merge to `main`, once: a burst of merges cancels the runs it overtakes and the surviving run
  checks everything since the last green run. A Monday run and a `v*` tag check every package and image.
- **Images** are built per app from `apps/<app>/Dockerfile`, scanned (HIGH and CRITICAL findings with a fix fail the
  run), published to the GitHub Container Registry with a signature and an SBOM, and run by digest.
- **Rollback** returns to the digests a deploy replaced.

## Environments

The Compose files live in `infra/compose/`. Environments share `compose-base.yaml`. Each has its own database, Redis
and keys.

| Environment | Files | Notes |
| --- | --- | --- |
| Local | `compose-base.yaml` + `local.yaml` | `pnpm stack up -d --wait`; loopback ports, no passwords |
| Staging | `compose-base.yaml` + `production.yaml` + `staging.yaml` | The production shape with smaller limits |
| Production | `compose-base.yaml` + `production.yaml` | `tooling/scripts/production-up.sh`; one secret per file in `.secrets/`; only the edge proxy publishes a port |

`INVICTUS_ENV` (`local`, `staging`, `production`) names the environment and prefixes every Redis key. Every service has
a memory, CPU and process limit; the api, the worker and the indexer answer `/livez` and `/readyz` on a private port.

## Observability

Processes log with pino and emit OpenTelemetry traces and metrics to a Collector, which redacts secrets, keeps every
error, slow and money-path trace plus a share of the rest, queues on disk when its backend is unreachable and forwards
to Grafana Cloud. Alert rules and their runbooks are in `infra/observability/` and `infra/runbooks/`.

## Releases

Versions follow semver and the milestones: v0.1.0 Alpha, v0.2.0 Beta, v1.0.0 Public launch. A release is cut when its
milestone closes: `tooling/scripts/release.sh <version>` tags `main` and publishes the GitHub release with notes grouped
by label. See [Releases](https://github.com/InvictusLP/invictus/releases).

## Contributing, security and licence

- How to work here: [CONTRIBUTING.md](CONTRIBUTING.md).
- Report a vulnerability privately: [SECURITY.md](SECURITY.md).
- Proprietary: [LICENSE](LICENSE).
