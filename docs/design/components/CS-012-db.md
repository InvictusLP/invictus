# CS-012: db

- Path: `packages/db`
- Status: Planned, no code yet
- Satisfies: FR-006, FR-011, FR-065, FR-095, FR-110, FR-111, FR-112, FR-113, FR-115; NFR-012, NFR-015, NFR-024, NFR-040,
  NFR-041, NFR-063
- Constrained by: ADR-0025, ADR-0047, ADR-0048, ADR-0050, ADR-0053, ADR-0054, ADR-0055, ADR-0056, ADR-0057, ADR-0080

## Responsibility

Postgres access: Kysely queries, migrations, the outbox, row-level security policies.

## Interface

- Queries per table family; migrations that expand, migrate, then contract.
- The outbox written in the same transaction as the change.

## Depends on

`core`, `config`; Postgres through PgBouncer.

## Invariants

- UUIDv7 keys, foreign keys, unique constraints for idempotency, no cascading deletes.
- No migration locks a busy table; every migration allows the previous image to run.
