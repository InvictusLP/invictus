# WP-01: Foundations

- Milestone: 0.1
- Stage: all stages
- Tier: standard; the owner reviews PR #22 with Greptile before it merges
- Components: [CS-006](../design/components/CS-006-core.md), [CS-007](../design/components/CS-007-config.md),
  [CS-008](../design/components/CS-008-observability.md), [CS-009](../design/components/CS-009-contracts.md)
- Needs: nothing
- Delivers: NFR-020, NFR-060, NFR-082
- Constrained by: ADR-0006, ADR-0016, ADR-0024, ADR-0042, ADR-0044, ADR-0045, ADR-0074, ADR-0084, ADR-0172, ADR-0174

## Goal

Give every later package the shared vocabulary it builds on: exact units and math, chains and addresses, pool identity
and value states in `core`; one parsed configuration; telemetry with upstream call counts; and the conventions of
`contracts`, with the local infrastructure every integration test needs.

## Scope

In:

- `packages/core` as opened in PR #22: units, fixed-point math with explicit rounding, CAIP-2 chains, branded addresses,
  pool identity, the value states of ADR-0024.
- `packages/config`: environment read once and parsed by zod; a missing or malformed variable stops the process.
- `packages/observability`: pino JSON logs with a correlation id, OpenTelemetry traces and metrics, the counter of
  upstream calls by environment, chain, provider, method and path (ADR-0090), secret redaction.
- `packages/contracts`: the conventions of ADR-0045 as shared zod schemas (CAIP-2 ids, pool keys, decimal strings, value
  states, RFC 9457 problems, a live topic envelope with snapshot, revision and delta), no procedure yet.
- `compose.yaml` of ADR-0066: Postgres 18 with TimescaleDB, the queue Redis and the cache Redis on localhost ports, with
  `pnpm infra:up` and `pnpm infra:down --volumes`.

Out:

- Procedures and routes (WP-08 onward).
- Migrations (WP-02).
- Anything chain-specific beyond ids.

## Read first

- [CS-006](../design/components/CS-006-core.md), [CS-007](../design/components/CS-007-config.md),
  [CS-008](../design/components/CS-008-observability.md), [CS-009](../design/components/CS-009-contracts.md).
- ADR-0024 (value states), ADR-0045 (contract conventions), ADR-0016 (coverage floors), ADR-0174 (layout and imports).
- The template [agents.md](../templates/agents.md): each new package gets its AGENTS.md and a CLAUDE.md holding only
  `@AGENTS.md` (ADR-0172).

## Steps

1. Answer the review of PR #22 (`feat/core`) and merge it after the owner approves; keep `core` free of workspace
   imports and at 100% coverage.
2. Create `packages/config` with one `loadConfig(schema)` that parses `process.env` with zod at startup and exports a
   frozen object; give `.env.example` every variable name with a comment and no value.
3. Create `packages/observability`: a pino logger factory with redaction paths for keys, tokens and URLs; an OTLP
   exporter configured from `config`; a `countUpstream({chain, provider, method, path})` counter; a correlation id
   carried through async context.
4. Create `packages/contracts` with the base schemas: `ChainId`, `PoolKey`, `TokenRef`, `Amount` (decimal string plus
   decimals), `Valued<T>` (exact, stale with age, unavailable with reason, disputed with both values), `Problem` (RFC
   9457), `LiveEnvelope` (topic, revision, snapshot or delta). Export inferred types.
5. Add `compose.yaml` with images pinned by digest in one place (ADR-0069) and root scripts `infra:up`, `infra:down`.
6. Write AGENTS.md and CLAUDE.md in each new package; update the specs CS-007, CS-008, CS-009 with anything learned.
7. Run `pnpm run check:traceability`, `pnpm run boundaries`, `pnpm exec knip`, `pnpm lint`, `pnpm check-types`.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/core` | PR #22, after review |
| 2 | `feat/config-observability` | `config`, `observability`, `.env.example` |
| 3 | `feat/contracts-base` | `contracts` base schemas and their tests |
| 4 | `chore/compose` | `compose.yaml` and the infra scripts |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Units and math properties (round trip, rounding direction, no silent truncation) | property | NFR-020 |
| A malformed or missing variable stops `loadConfig` with the variable named, never its value | unit | ADR-0038 |
| Redaction removes keys, tokens and URLs from logs and spans | unit | ADR-0074, ADR-0087 |
| Every base schema accepts its examples and refuses a zero standing in for a missing value | unit | NFR-020 |
| `infra:up` brings Postgres, TimescaleDB and both Redis to healthy | manual, recorded | ADR-0066 |
| Coverage thresholds fail CI below 90% lines and 85% branches per package | CI | NFR-060 |
| The workspace builds on Node 24 with the stack of NFR-082, no other runtime | CI | NFR-082 |

## Done when

- [ ] `pnpm test` runs every package at its coverage floor; `core` at 100% of branches.
- [ ] `pnpm run boundaries` and `pnpm exec knip` pass; no package imports an app.
- [ ] `pnpm infra:up` then `pnpm infra:down --volumes` leave nothing behind (`docker ps -a`, `docker volume ls`).

## Risks and rollback

- A convention in `contracts` changes later and ripples through every caller: keep the base small and add fields only
  when a procedure needs them (ADR-0045).
- Rollback: each PR reverts on its own; nothing runs in production yet.
