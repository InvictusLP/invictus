# AGENTS.md

Guidance for agents and people working in this repository; `CLAUDE.md` only imports this file. INVICTUS is a
multichain terminal for liquidity providers: discover pools, analyze them and manage positions on seven chains.

## Code is the specification

This repository holds code only. The code, its contract (`packages/contracts`, from the web's OpenAPI and zod) and its
tests say what INVICTUS does. Design records, ADRs, requirements and research live in the private repositories
[invictus-specs](https://github.com/frzxw/invictus-specs) and `invictus-research`; read them for the reason behind a
choice, not as a gate. Where they disagree with code and tests, code and tests win, except for the rules below.

## Rules that are easy to break

These bind; changing one is the owner's decision.

- Never invent a value: a value is exact, `stale`, `unavailable` or `disputed`, never a placeholder zero. Amounts are
  `bigint` in code; token amounts on the wire are base-unit integer strings with their decimals (ADR-0024).
- INVICTUS holds no user key and signs nothing without the user's confirmation (ADR-0026, ADR-0111); the one exception
  is automation through a signer within the policy the user approved (ADR-0167). Every transaction is decoded,
  validated and simulated first (ADR-0112).
- Where a check is not proven, fail closed (ADR-0110, ADR-0113, ADR-0118).
- The browser never calls an RPC endpoint or a third party (ADR-0123); any URL INVICTUS does not control goes through
  the guarded fetch (ADR-0036).
- User data is kept; only the user's erasure request removes personal data (ADR-0025, ADR-0080).
- The console is reachable only on the tailnet, and maintainers are not user accounts (ADR-0173, ADR-0205).
- Dependencies: add one only when its code is written, at least seven days old, license on the allowlist
  (ADR-0012, ADR-0013); a package name suggested by a model is checked before it is installed (ADR-0015).

## Commands

```sh
pnpm install                     # also installs the git hooks (lefthook)
pnpm lint                        # Biome
pnpm format                      # Biome, applying fixes
pnpm check-types                 # TypeScript, per workspace
pnpm build
pnpm run lint:md                 # markdownlint
pnpm run boundaries              # dependency-cruiser
pnpm exec knip                   # unused files, exports, dependencies
pnpm run check:licenses
pnpm run check:audit-ignores
pnpm run check:openapi            # packages/contracts/openapi.json matches the registry
pnpm run check:lint-rules         # the security lint plugins (biome-plugins/) still catch their fixture
```

Tests run on Vitest (ADR-0016): `pnpm test` at the root, or `pnpm --filter <package> test`.

## Repository map

`apps/` holds web, api, worker, indexer, telegram and console; `packages/` the layered packages (ADR-0174). A package
or app is created when its first code is written, with a short `AGENTS.md` (what it is, its commands, rules that apply
only there) and a `CLAUDE.md` that holds only `@AGENTS.md`. Read the nearest `AGENTS.md` before changing code under it.

## Making a change

- Branch from `main`; `main` takes squash-merged pull requests that pass CI (ADR-0023).
- Commits: `type(scope): outcome`, the scope an app or package, `deps` or `ci`, or none (ADR-0017).
- Keep a pull request near 400 changed lines (ADR-0018). Anything that moves money, signs or authenticates waits for
  the owner's approval (ADR-0171).
- Report what was run, with its output; say what was not verified.

## Lessons learned

Rules added after an incident or a check that failed twice for the same reason, each with its source.

- None yet.

<!-- markdownlint-disable MD013 MD025 -->
<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
<!-- markdownlint-enable MD013 MD025 -->
