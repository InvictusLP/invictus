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
pinned Docker image. CI runs every check again, plus link checks, `pnpm audit` and the license allowlist.

Workspaces:

- `packages/typescript-config`: shared `tsconfig` bases
