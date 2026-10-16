# INVICTUS

A multichain terminal for liquidity providers: discover pools, analyze them and manage liquidity positions.

A pnpm + Turborepo monorepo. Node and pnpm versions are pinned in `.nvmrc` and `package.json`.

```sh
pnpm install
pnpm lint          # Biome: lint and format check
pnpm format        # Biome: apply fixes and formatting
pnpm check-types   # TypeScript, per workspace
pnpm build
```

Workspaces:

- `packages/typescript-config`: shared `tsconfig` bases
