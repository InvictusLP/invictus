# WP-02: Database

- Milestone: 0.1
- Stage: load
- Tier: complex: it creates the roles and row-level security that guard user data
- Components: [CS-012](../design/components/CS-012-db.md)
- Needs: [WP-01](WP-01-foundations.md)
- Delivers: NFR-015, NFR-020, NFR-040
- Constrained by: ADR-0037, ADR-0047, ADR-0048, ADR-0050, ADR-0053, ADR-0054, ADR-0055, ADR-0056, ADR-0067, ADR-0175,
  ADR-0177, ADR-0178

## Goal

Create the schemas the first slice writes and reads, with the roles, grants and row-level security of the data model, so
that every later package queries a real database through Kysely.

## Scope

In:

- `packages/db` with Kysely, `pg`, migrations and generated table types.
- Schemas for 0.1: `types`, `network`, `dex`, `asset`, `market`, `account`, `portfolio` (balances, holdings),
  `execution`, `system`, `audit`, with hypertables for events, `swaps`, `candles_ltf` and `candles_htf`.
- Roles `migrator`, `api`, `worker`, `indexer`, `admin`, `readonly` with timeouts and grants; RLS on every table with
  `principal_id`; append-only triggers; the outbox.
- The CI security check that fails when a table of user data has no policy.

Out:

- `reward`, `social`, `alert`, `compliance` and `admin` schemas (their milestones).
- Production backups (WP-13).

## Read first

- [data-model.md](../design/data-model.md): every schema section the slice uses, the RLS rules and the roles.
- `invictus-research/2026-10-db-audit`: `roles.sql`, `security.sql` and the checks S1 to S10 already proven.
- ADR-0175 (schema by domain, owner per principal, no FK into hypertables), ADR-0177 (`sources` docs), ADR-0178 (USD
  columns and `usd_coverage`).

## Steps

1. Add `packages/db` with a Kysely instance per role, connecting through PgBouncer settings (ADR-0053), with
   `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` per role.
2. Write migration 0001 for the domains in `types` (uint256, int256, address, bytes32, hash, bps, ppb, doc, payload).
3. Write one migration per schema, in the order of the foreign keys: `network`, `dex`, `asset`, `market`, `account`,
   `portfolio`, `execution`, `system`, `audit`. Follow the ERDs exactly; keys are UUIDv7 or the natural keys shown.
4. Turn events, `swaps` and both candle tables into hypertables with the chunk sizes of the data model; add the 30-day
   retention on raw events and 7 days on `candles_ltf` (ADR-0097).
5. Create the roles, grants and policies: each policy compares the row's own `principal_id` with
   `nullif(current_setting('app.principal_id', true), '')::uuid` in USING and WITH CHECK.
6. Add the append-only triggers and the outbox table with its index on undispatched rows.
7. Generate table types with `kysely-codegen` into `packages/db/src/types.ts` and commit them.
8. Port the security checks S1 to S10 from the db-audit study into an integration test that runs in CI.
9. Write `withPrincipal(db, principalId, fn)` that runs `fn` in a transaction with
   `set_config('app.principal_id', …, true)`.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/db-base` | package, connection per role, domains |
| 2 | `feat/db-chain-schemas` | `network`, `dex`, `asset`, `market` with hypertables |
| 3 | `feat/db-user-schemas` | `account`, `portfolio`, `execution`, `system`, `audit` |
| 4 | `feat/db-security` | roles, grants, policies, triggers, the CI security check |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Migrations apply on an empty database and again on one at the previous version | integration | NFR-063 |
| S1 to S10: an unset principal sees nothing; one principal never reads or writes another's rows; append-only tables refuse UPDATE and DELETE | integration | NFR-040, ADR-0037 |
| No foreign key points at a hypertable | integration | ADR-0175 |
| Inserting the same event twice is refused by its unique key | integration | NFR-015 |
| Amounts round-trip as exact integers; an unread value is stored as its state, never 0 | property | NFR-020 |

## Done when

- [ ] `pnpm --filter @invictus/db test` passes on a fresh `pnpm infra:up` with every check S1 to S10.
- [ ] The CI security check fails on a deliberately added table without a policy, then passes once it is removed.
- [ ] Each migration runs with `lock_timeout` and creates indexes `CONCURRENTLY` where the table exists (ADR-0055).

## Security

- Trust boundary: api to database. Threat model rows "One user reads another's data" and "A request changes fields it
  should not" are met here; the plan names them.

## Risks and rollback

- A schema change after data exists needs expand, migrate, contract (ADR-0067): keep 0.1 migrations additive.
- Rollback: before production data, drop and rebuild; after, only forward migrations.
