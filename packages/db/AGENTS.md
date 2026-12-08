# db

`@invictus/db`: the INVICTUS database as code. One Postgres 18 with TimescaleDB, its cluster roles, and the
Kysely migrations that build every schema, table, grant and row-level security policy. The migrations and their tests
are the data model.

## Files

| Path | What |
| --- | --- |
| `bootstrap/roles.sql` | Cluster roles and their timeouts, run once by a superuser (compose runs it at init) |
| `src/migrations/` | One migration per schema group, in dependency order; `index.ts` lists them |
| `src/migrate.ts` | The migrator entry |
| `tests/integration/` | Integration tests against a real database; `global-setup.ts` starts it from infra/compose/compose-base.yaml's image and `roles.sql` |
| `../../infra/compose/compose-base.yaml` | Local Postgres on `127.0.0.1:5442`, the image pinned by digest |

## Commands

```sh
pnpm stack up -d --wait                            # from the repository root
export DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus
pnpm --filter @invictus/db migrate                 # latest; also up, down (one step) and reset (all)
pnpm --filter @invictus/db test                    # starts its own Postgres through Testcontainers; Docker must run
pnpm stack down -v                                 # removes the container and its volume
```

## Rules here

- A migration is never edited once a staging or production database has run it: a change is then a new migration. Until
  then, one on main may be edited in place; reset local databases with `pnpm stack down -v`. Every migration has a
  working `down`, and the test runs up, down to empty and up again.
- Never lock a busy table: add a column without a volatile default, build an index `CONCURRENTLY` in a
  migration of its own, add a constraint `NOT VALID` and validate it in a later one.
- Hypertables only gain columns: a type change goes through a new column. No foreign key points at a hypertable.
- Every object is owned by `migrator` (`asMigrator`); app roles own nothing and get only the grants
  their writes need.
- Every table with `principal_id` has row-level security enabled and forced, with its policies; a child references
  its parent by `(parent_id, principal_id)`. No foreign key cascades, but the keys from the worker-derived rows of a pool
  (`pool_cards`, `pool_risks`, `pool_windows`) to `market.pools`, which a rollback of the pool's creation removes with it
  (`pool_days` cannot cascade, so the indexer, which may only delete there, removes the pool's days first);
  append-only tables carry the `append_only` trigger. The tests check all of this from the catalog, so a new table
  that breaks a rule fails CI.
- Names: snake_case, a schema per domain, tables in the plural but for mass nouns (`audit.log`, `system.outbox`). A
  timestamptz ends in `_at`, `_until` or `_time`; a date in `_on`; a USD figure is `numeric` ending in `_usd`; an
  interval is `starts_at` and `ends_at`; a closed set is `kind` or `status`, never `type`. No binary float (IEEE 754),
  `money`, `varchar` or `timestamp` without a time zone. Every foreign key has an index, but one to a small reference
  table listed in the test.
- A value the contract also carries is spelled as the contract spells it (`speed-up`, `spl-delegate`); a value only
  the database knows is snake_case.
- A closed set is a check, not an enum; a missing figure is NULL, never a placeholder zero. A seed carries only a
  decided value.
- Every index names the read path it serves in a comment; an index nothing reads is dropped. Prefer one composite
  index matching the query's equality-then-range order over several single-column ones.
- One writer per table: a role gets INSERT, UPDATE or DELETE only on what it owns. Where two roles write one table,
  column-level grants or row-level policies split it, and a test checks the grants against the table
  of writers.
- A trigger or function enforces only an invariant the application cannot (append-only, revision order); business
  logic stays in code.
- The `console` role writes a `console` table only by the columns a flow of the console needs (a maintainer's role and removal,
  a passkey's use counter and removal, a session's touch and end; inserts by the columns the flow supplies) and deletes
  nothing; a login, a key, a credential and a hash never change once written.

## Lessons learned

- None yet.
