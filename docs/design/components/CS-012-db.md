# CS-012: db

- Path: `packages/db`
- Status: Planned, no code yet
- Satisfies: FR-006, FR-011, FR-065, FR-095, FR-110, FR-111, FR-112, FR-113, FR-115, FR-117, FR-118; NFR-012, NFR-015,
  NFR-024, NFR-040, NFR-041, NFR-063
- Constrained by: ADR-0025, ADR-0037, ADR-0041, ADR-0047, ADR-0048, ADR-0050, ADR-0053, ADR-0054, ADR-0055, ADR-0056,
  ADR-0057, ADR-0080, ADR-0175, ADR-0176, ADR-0177, ADR-0178

## Responsibility

Postgres access: Kysely queries, migrations, the outbox, roles, grants and row-level security policies. The schemas and
tables are in [data-model.md](../data-model.md).

## Interface

- Queries per table family; migrations that expand, migrate, then contract.
- The outbox written in the same transaction as the change.
- The first migrations create the roles, grants and policies; a security check runs in CI and fails on a table of user
  data without a policy.
- Every query sets `app.principal_id` for its transaction with `set_config(..., true)`; values are bound parameters.

## Depends on

`core`, `config`; Postgres through PgBouncer.

## Invariants

- UUIDv7 keys, foreign keys, unique constraints for idempotency, no cascading deletes.
- No migration locks a busy table; every migration allows the previous image to run.
- `migrator` owns every object; `api`, `worker`, `indexer`, `admin` and `readonly` own nothing, bypass no row-level
  security and each has statement, lock and idle-transaction timeouts.
- Deny by default: a role reads or writes only what it is granted; PUBLIC has no access.
- Every table with `principal_id` has row-level security; an unset principal sees nothing.
- Append-only tables refuse UPDATE and DELETE by trigger; no foreign key points at a hypertable.
