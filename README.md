# INVICTUS

A multichain terminal for liquidity providers: discover pools, analyze them and manage liquidity positions.

A pnpm + Turborepo monorepo. Node and pnpm versions are pinned in `.nvmrc` and `package.json`.

```sh
pnpm install
pnpm lint          # Biome: lint and format check
pnpm format        # Biome: apply fixes and formatting
pnpm check-types   # TypeScript, per workspace
pnpm build
pnpm lint:md       # markdownlint
pnpm boundaries    # dependency-cruiser: workspace import rules
pnpm knip          # unused files, exports and dependencies
```

`pnpm install` also installs the git hooks (lefthook): Biome, markdownlint and gitleaks before a commit, commitlint on
the message, type checks and boundaries before a push. gitleaks runs from `PATH` if installed, otherwise from its
pinned Docker image. CI runs on `main` after each merge (what changed, and those apps' images), weekly on everything,
and on a branch on demand; it repeats every check, plus `pnpm audit` and the license allowlist.

The Compose files live in `infra/compose/`. Environments share `base.yaml` and add one file each; they never share a
database, Redis or key:

- **Local:** `pnpm stack up -d --wait` runs `base.yaml` with `local.yaml`. Postgres listens on `127.0.0.1:5442`,
  the queue Redis on `6389` and the cache Redis on `6390`, without passwords.
- **Production:** `tooling/scripts/production-up.sh` runs `base.yaml` with `production.yaml` and the server's `.env`,
  and the deploy writes one file per secret to `.secrets/`. Nothing publishes a port but the edge proxy.
- **Staging:** `staging.yaml` goes after `production.yaml` on the staging server, with smaller limits.

Workspaces:

- `packages/typescript-config`: shared `tsconfig` bases
