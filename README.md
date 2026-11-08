# INVICTUS

A multichain terminal for liquidity providers: discover pools, analyze them and manage liquidity positions on
Ethereum, Base, BSC, Robinhood, Arc, HyperEVM and Solana.

## How it fits together

```text
browser ──► web (static shells) ──► api ──► Postgres + TimescaleDB
                                     │        ▲
                                     ▼        │ one writer per table
                                cache Redis   │
                                     ▲        │
chains ──► indexer (follows heads, decodes pools) ──┘
providers ──► worker (queue jobs and leased loops) ──► queue Redis (BullMQ)
```

| Workspace | What it is | State |
| --- | --- | --- |
| `apps/web` | The terminal: Next.js exported as static shells, rendered on the client | built |
| `apps/api` | Every contract operation over HTTP, one live WebSocket per tab | built |
| `apps/indexer` | Follows each chain's head and writes swaps, candles, positions and pool state | built |
| `apps/worker` | Queue jobs and leased loops: provider reads, enrichment, history, backfills | built |
| `apps/telegram` | The Telegram bot, a client of the api | planned |
| `apps/console` | Maintainers' screens on the private network | planned |
| `packages/*` | Shared code with one owner per concern: `contracts`, `core`, `chains`, `protocols`, `providers`, `data`, `db`, `transactions`, `wallets`, `config`, `observability` | built |

Each workspace has an `AGENTS.md` that says what it holds and its own rules. The repository-wide rules are in
[AGENTS.md](AGENTS.md); they bind people and agents alike.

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

`pnpm stack --profile apps up -d --wait` builds and runs the api, worker and web images against the local stores.
`pnpm stack down -v` removes the containers and their volumes.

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

## Environments

The Compose files live in `infra/compose/`. Environments share `base.yaml` and add one file each; they never share a
database, Redis or key:

- **Local:** `pnpm stack up -d --wait` runs `base.yaml` with `local.yaml`. Postgres listens on `127.0.0.1:5442`,
  the queue Redis on `6389` and the cache Redis on `6390`, without passwords.
- **Production:** `tooling/scripts/production-up.sh` runs `base.yaml` with `production.yaml` and the server's `.env`,
  and the deploy writes one file per secret to `.secrets/`. Nothing publishes a port but the edge proxy.
- **Staging:** `staging.yaml` goes after `production.yaml` on the staging server, with smaller limits.

Images are built per app from `apps/<app>/Dockerfile`, published to the GitHub Container Registry on every push to
`main`, and run by digest.

## Releases

Versions follow semver and the milestones: v0.1.0 Alpha, v0.2.0 Beta, v1.0.0 Public launch. A release is cut when its
milestone closes: `tooling/scripts/release.sh <version>` tags `main` and publishes the GitHub release with notes grouped
by label. See [Releases](https://github.com/frzxw/invictus-app/releases).

## Contributing, security and licence

- How to work here: [CONTRIBUTING.md](CONTRIBUTING.md).
- Report a vulnerability privately: [SECURITY.md](SECURITY.md).
- Proprietary: [LICENSE](LICENSE).
