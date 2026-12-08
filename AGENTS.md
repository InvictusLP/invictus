# AGENTS.md

How to work in this repository, for people and agents. `CLAUDE.md` files only import their `AGENTS.md`. INVICTUS is a
multichain terminal for liquidity providers: discover pools, analyze them and manage positions on seven chains.

The code, its contract (`packages/schemas`) and its tests are the specification. Read the nearest `AGENTS.md` before
changing code under it: it narrows these rules for its folder and never loosens them.

## Rules that bind

Changing one of these is the maintainers' decision, never a side effect of a change.

- **No invented values.** A value is `exact`, `stale`, `provisional` (before confirmation), `disputed` or `unavailable`
  (with a reason), never a placeholder zero. A measured zero is data; a missing figure is absent, not 0.
- **Exact numbers.** Amounts are `bigint` with their decimals; prices and USD values are ratios with a named rounding
  until stored. On the wire a token amount is its base units as an integer string beside its decimals; prices and
  percents are decimal text. No binary floats for money, anywhere.
- **No custody.** INVICTUS holds no user key and signs nothing without the user's confirmation; the one exception is
  automation through a signer acting within a policy the user approved. Every transaction is decoded, validated and
  simulated before it is offered for signing.
- **Fail closed.** Where a check is not proven to pass, the action stops.
- **One way out.** The browser calls only INVICTUS's own API, never an RPC endpoint or a third party. Every URL INVICTUS
  does not control is fetched through the guarded fetch (scheme, resolved address, redirects, size, type, timeout).
- **User data is kept.** Only the user's own erasure request removes personal data.
- **The console is a separate system.** It has its own origin and maintainer accounts, never user accounts; sign-in is
  by passkey only, a role (viewer, operator, admin) is checked at the data layer, every change needs a fresh passkey
  assertion and lands in the append-only audit log, and it is rate limited, with an optional address allowlist.
- **Libraries where they earn it.** A package comes in where the mechanism is hard to get right or security-sensitive
  (vendor and chain SDKs, crypto, parsers of untrusted formats, HTTP plugins such as cookies, CORS and security headers,
  retries, queues). Plain code or a platform API wins over a package for a few lines or a single call. A pull request
  that adds a package says why plain code does not do.
- **Dependencies.** A new one is added only with the code that uses it, at least seven days after its release, with a
  licence on the allowlist (`pnpm run check:licenses`). Verify that a suggested package name exists and is the
  intended one before installing it.

## Architecture

```text
apps/      web · api · worker · indexer · telegram · console      (composition roots; an app never imports an app)
packages/  schemas · ui                                           (shared by the browser and the server)
           data · protocols · chains · providers · transactions · wallets · db
           config · observability · core                          (foundations)
infra/     runtime configuration the Compose files mount (observability: Collector, alerts, runbooks)
tooling/   repository checks: scripts/ (the check:* commands, CI helpers), biome/ (lint plugins and their fixture)
```

The Compose files live in `infra/compose/`: `compose-base.yaml` (what every environment runs), `local.yaml` and
`production.yaml`. `pnpm stack <command>` runs Compose with the local pair.

- `pnpm run boundaries` (`.dependency-cruiser.cjs`) holds the import graph; it is the authority, this map is a guide.
  The web imports only `schemas`, `core` and `ui`; `core` imports nothing; a package never imports an app.
- Each concern has one owner: chain access in `chains`, decoding and pool math in `protocols`, third-party answers in
  `providers`, derivation (registry, prices, candles, windows) in `data`, persistence in `db`, wire shapes in
  `schemas`, transaction safety in `transactions`. Reuse the owner's export; a second copy of a shape, a formula or
  a normalisation is a defect.
- **One writer.** Each table and each Redis key or channel pattern has exactly one writing process; others read. Where
  two processes write parts of one record, each part carries its own revision and Postgres grants (per column or per
  row) enforce the split. Redis users are per process with only their key patterns.
- **Pure core.** Code in `data`, `protocols` and every handler takes time and I/O as parameters, so live work, backfill
  and replay give the same rows from the same inputs.
- **Settings, not constants.** Thresholds, intervals, cadences and budgets come from `system.settings` through
  `config`, each with a default and a test.
- A folder holds one responsibility; a file name never repeats its folder, tests included (`orient/pair.ts`,
  `indexing/order.test.ts`, never `indexing/indexing.test.ts`): a test is named after what it covers. `pnpm run
  check:names` holds this. Chains and protocols are one folder each, one file per protocol variant (`uniswap/v3.ts`).
  Adding a chain, protocol or provider touches its own folder and its registration, nothing unrelated.

## Data, I/O and reliability

- **Untrusted input** (chain data, provider answers, token metadata, request bodies) is parsed once at the boundary by
  a strict zod schema with bounds; text is stored and shown as text.
- **Identities** are structural: CAIP-2 chains inside, chain-qualified tokens and accounts, the five-part pool
  identity, the pool-qualified position. On the public wire a chain is its lowercase slug (`robinhood`, never
  `eip155:4663`); `core` owns the one slug-to-CAIP-2 map and the api converts at its boundary. A native asset has its own
  reference, never a zero address. Market cap is never FDV, and one pool's figure never stands in for another's.
- **I/O is expensive.** Batch reads (Multicall, `IN` lists, one query per page), coalesce identical requests, cache only
  with a revision and a TTL, and bound every concurrency, queue, buffer and response size. No N+1 query or call.
- **Idempotent.** Every insert and job is keyed so a retry, a redelivery or a replay writes the same rows; a write that
  races another carries a revision and loses when older. Retries are finite, with backoff; nothing is swallowed.
- **Algorithms** state their input size and cost; the simplest one meeting the bound wins, and it ships with a
  property test against a naive oracle.
- **Secrets** come from the environment (files in production), are named by id, and never reach a log, a metric label,
  an error message or a URL that is logged.

## Database

`packages/db/AGENTS.md` holds the schema rules. In short: a migration goes up, down and up again; it never locks a busy
table; every index serves a named read path; every foreign key is indexed; constraints encode the business rule; app
roles own nothing and get only the grants their writes need.

## Environments

`infra/compose/compose-base.yaml` runs Postgres with TimescaleDB, the queue Redis (`noeviction`, AOF) and the cache Redis
(bounded, LRU).

- **Local:** `pnpm stack up -d --wait`; Postgres on `127.0.0.1:5442`, Redis on `6389` (queue) and `6390` (cache),
  no passwords.
- **Production:** `tooling/scripts/production-up.sh` (the base plus `production.yaml`); secrets as files in
  `.secrets/`; no port is published but the edge proxy's. Every service has `mem_limit`, `cpus` and `pids_limit`.
  **Staging:** `staging.yaml` after `production.yaml`, the same shape with smaller limits.
- **Networks:** one per store (`db`, `queue`, `cache`, each `internal` in production); a service joins only the
  stores it uses (api: db, cache; worker groups: db, queue, and cache for the loops; indexer: db, cache; web and
  collector: none; the Node apps except web also keep the default network for outbound calls). The Node apps run
  under Compose's `init`, since their images' entrypoint `exec`s Node as PID 1. `pnpm run check:compose` holds both.
- **Health:** the api, the worker and the indexer answer `/livez` (the process runs) and `/readyz` (its stores answer,
  it is started, not draining, and no chain has halted) on a private port, 8081, which Compose never publishes; their
  Compose healthchecks call `/readyz`. The worker and the indexer read `HEALTH_HOST`, `HEALTH_PORT` and
  `HEALTH_TIMEOUT_MS` (a check slower than that counts as not ready).
- **Deploy:** `tooling/scripts/deploy.sh <digests-file>` promotes images by digest after `cosign` verifies CI's
  signature, and `--rollback` returns to the digests it replaced; CI also attaches each image's SBOM. The steps are in
  `infra/runbooks/` (deploy, scale, rotate a secret).
- **Backups:** `tooling/scripts/backup.sh` (run daily by `infra/backup/invictus-backup.timer`) dumps Postgres, checks the
  archive, writes its checksum and copies both, encrypted, to an S3-compatible bucket (`BACKUP_S3_ENDPOINT`,
  `BACKUP_S3_BUCKET`, credentials as secret files) with 7 daily and 4 weekly copies;
  `tooling/scripts/restore-drill.sh` rehearses the restore into a throwaway Postgres. See
  `infra/runbooks/backup-and-restore.md`.
- **Images:** one per app that has code (`apps/<app>/Dockerfile`, built from the repository root). CI builds, scans
  and, on a `v*` tag, pushes each to GHCR and prints its digest; production runs it by that digest
  (`INVICTUS_<APP>_DIGEST`). The apps sit behind profiles: `apps` starts all of them
  (`pnpm stack --profile apps up -d --wait`); each service has a profile of its own name (`api`, `worker`, `indexer`,
  `web`; `telegram` only by its own profile) that starts it with its stores only.
  An image holds no secret: production mounts each as a file, which the entrypoint turns into its variable.
- `INVICTUS_ENV` (`local`, `staging`, `production`) names the environment and prefixes every Redis key; `NODE_ENV`
  never tells environments apart. Environments share no database, Redis, key or wallet-vendor app.

## Commands

```sh
pnpm install                     # also installs the git hooks
pnpm lint                        # Biome
pnpm format                      # Biome, applying fixes
pnpm check-types                 # TypeScript, per workspace
pnpm test                        # Vitest; database tests start their own Postgres through Testcontainers; Docker must run
pnpm build
pnpm run lint:md                 # markdownlint
pnpm run boundaries              # dependency-cruiser
pnpm exec knip                   # unused files, exports, dependencies
pnpm run check:licenses
pnpm run check:audit-ignores
pnpm run check:openapi           # packages/schemas/openapi.json matches the registry
pnpm run check:lint-rules        # the security lint plugins still catch their fixture
pnpm run check:neutral           # no ADR, spec or other-repository citations in tracked files
pnpm run check:names             # no file named after its folder
pnpm run check:fetch             # server code reaches the network only through the guarded fetch
pnpm run check:deploy            # deploy refuses a digest a stubbed verifier rejects, and rolls back
pnpm run check:compose           # the Compose files keep their network, init and limit rules
```

Iterate on the narrowest check (`pnpm --filter <package> test`), then run the full set below before a pull request.
Turborepo follows its installed version: read `node_modules/turbo/docs` before changing `turbo.json`.

## Making a change

1. Find the owner of the concept and read its code, exports and tests; reuse or extend it before adding anything.
2. Write the test of the behaviour first where it is practical: a unit test beside its source (`pair.ts`,
   `pair.test.ts`), an integration test in its package's `tests/integration/`. Fixtures and fakes live in
   `tests/fixtures/` and `tests/fakes/`, end-to-end tests of an app in `tests/e2e/`, and helpers shared across packages
   are exported from `tests/index.ts` as the `./tests` subpath. Deterministic tests never call a live provider.
3. Make the smallest change that meets the task; no speculative abstraction, wrapper or option.
4. Done when all of these pass, with their output in the pull request:

   ```sh
   pnpm lint && pnpm check-types && pnpm test && pnpm run boundaries && pnpm exec knip && pnpm run lint:md
   ```

- Branch from `main`; `main` takes squash-merged pull requests that pass their Done-when and whose `ci` run is green
  (`.github/workflows/ci.yml`, triggered by `pull_request`; a convention until GitHub can require the check, see
  CONTRIBUTING.md). The `ci` run on a pull request checks the packages it affects. Each merge to `main` is checked
  again, incrementally (what changed since the last green run, a burst of merges cancelling the runs it overtakes), a
  Monday run checks every package and builds and scans every image, a `v*` tag pushes the images, and a branch can be
  checked on demand (`gh workflow run ci --ref <branch>`).
- Commits and pull request titles: `type(scope): outcome`; the scope is an app or package name, `deps` or `ci`, or
  none.
- A pull request stays near 400 changed lines, closes its issue and follows `.github/pull_request_template.md`. One
  that moves money, signs or authenticates opens as a draft with its plan and waits for approval.
- A pull request opens as a draft and is marked ready once its Done-when passes locally; a round of fixes goes up as
  one push.
- Every review comment is fixed or answered with a reason before merge. History on a shared branch is never
  rewritten; a false secret-scan finding goes in `.gitleaksignore` by fingerprint.
- Report what was run with its output, and what was not verified.
- A new app or package gets its `AGENTS.md` (what it is, its commands, its own rules) and a `CLAUDE.md` holding only
  `@AGENTS.md`. A planned one already has its folder with these two files; `package.json` and code arrive with its
  first task.

## Lessons learned

Rules added after an incident or a check that failed twice for the same reason, each with what happened.

- None yet.
