# AGENTS.md

Guidance for agents and people working in this repository; `CLAUDE.md` only imports this file (ADR-0172). INVICTUS
is a multichain terminal for liquidity providers: discover pools, analyze them and manage positions on seven chains.

## Sources of truth

1. [docs/decisions](docs/decisions/README.md): ADRs. An accepted ADR is followed; changing one is a new ADR that
   supersedes it. A `Proposed` ADR is not built on.
2. [docs/requirements](docs/requirements/README.md): what to build (`FR-`, `NFR-`, `US-`), by milestone.
3. [ARCHITECTURE.md](ARCHITECTURE.md): the map; [docs/design](docs/design/README.md) holds the flows and diagrams below
   it. The research behind decisions is in the separate `invictus-research` repository (ADR-0002).

When code and an ADR disagree, the ADR holds and the code is the bug. When two ADRs seem to disagree, stop and ask.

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
pnpm run check:traceability      # ADRs ↔ requirements ↔ stories ↔ component specs; --write regenerates the matrix
pnpm run sync:diagrams           # copy docs/design/diagrams/*.mmd into the Markdown that shows them
pnpm run check:diagrams          # blocks in sync, every diagram renders (mermaid-cli or Docker)
```

Tests run on Vitest from the first package with code (ADR-0016); no test suite exists yet.

## Repository map

`apps/` holds web, api, worker, indexer, telegram and admin; `packages/` the layered packages (ADR-0174). A package or
app is created when its first code is written. [docs/README.md](docs/README.md) indexes every document by delivery
phase.

## Apps and packages

Each app and package has its own `AGENTS.md`, written with its first code from
[the template](docs/templates/agents.md): what it is, its component spec, its commands and the rules that apply only
there. Beside it, a `CLAUDE.md` holds only `@AGENTS.md`. `pnpm run check:traceability` fails when either is missing.
Read the nearest `AGENTS.md` before changing code under it.

## Rules that are easy to break

- Never invent a value: a value is exact, `stale`, `unavailable` or `disputed`, never a placeholder zero. Amounts are
  `bigint` in code and decimal strings on the wire (ADR-0024).
- INVICTUS holds no user key and signs nothing without the user's confirmation (ADR-0026, ADR-0111); the one exception
  is automation through a signer within the policy the user approved (ADR-0167). Every transaction is decoded,
  validated and simulated first (ADR-0112).
- Where a check is not proven, fail closed (ADR-0110, ADR-0113, ADR-0118).
- The browser never calls an RPC endpoint or a third party (ADR-0123); any URL INVICTUS does not control goes through
  the guarded fetch (ADR-0036).
- User data is kept; only the user's erasure request removes personal data (ADR-0025, ADR-0080).
- Dependencies: add one only when its code is written, at least seven days old, license on the allowlist
  (ADR-0012, ADR-0013); a package name suggested by a model is checked before it is installed (ADR-0015).

## Keeping context small

`docs/` holds about 280 files; read only what the task names. Start from the nearest `AGENTS.md` and the ids under
its "Read first", then open those files by path. A question that needs a search across `docs/` ("which ADR covers
X?") goes to a read-only subagent that returns the ids and the rule, not the files. `docs/plan/` is left out of
search by `.ignore`; open a work package by its path. A worktree for code only can skip it:
`git sparse-checkout set --no-cone '/*' '!/docs/plan/'`.

## Making a change

- Branch from `main`; `main` takes squash-merged pull requests that pass CI (ADR-0023).
- Commits: `type(scope): outcome`, the scope an app or package, `decisions`, `deps` or `ci`, or none (ADR-0017).
- Fill the pull request template: goal, ids served, tier, security impact, plan for complex changes, evidence
  (ADR-0152). Keep it near 400 changed lines (ADR-0018).
- Anything that moves money, signs or authenticates is complex: draft first with its plan, update the threat model if
  it touches a trust boundary, and wait for the owner's approval (ADR-0171).
- A requirement change updates `docs/requirements` and passes `check:traceability` in the same pull request (ADR-0151).
- A component's code changes with its spec in `docs/design/components` (ADR-0161).
- Report what was run, with its output; say what was not verified.

## Lessons learned

Rules added after an incident or a check that failed twice for the same reason, each with its source (ADR-0157,
ADR-0172).

- None yet.

<!-- markdownlint-disable MD013 MD025 -->
<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
<!-- markdownlint-enable MD013 MD025 -->
