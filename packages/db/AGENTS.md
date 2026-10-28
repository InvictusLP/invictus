# db

`@invictus/db`: the INVICTUS database as code. One Postgres 18 with TimescaleDB (ADR-0047), its cluster roles, and the
Kysely migrations that build every schema, table, grant and row-level security policy (ADR-0048). The design behind it
is `invictus-specs/docs/design/data-model.md` with the e2e review's delta of 2026-10-26; where they disagree with the
migrations and tests here, the migrations and tests win.

## Files

| Path | What |
| --- | --- |
| `bootstrap/roles.sql` | Cluster roles and their timeouts, run once by a superuser (compose runs it at init) |
| `src/migrations/` | One migration per schema group, in dependency order; `index.ts` lists them |
| `src/migrate.ts` | The migrator entry |
| `test/` | Integration tests against a real database |
| `../../compose.yaml` | Local Postgres on `127.0.0.1:5442`, the image pinned by digest |

## Commands

```sh
docker compose up -d --wait                        # from the repository root
export DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus
pnpm --filter @invictus/db migrate                 # latest; also up, down (one step) and reset (all)
export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus_test
docker compose exec -T postgres createdb -U postgres invictus_test
docker compose exec -T postgres psql -U postgres -d invictus_test -f /docker-entrypoint-initdb.d/100_roles.sql
pnpm --filter @invictus/db test                    # skipped, with a message, when TEST_DATABASE_URL is unset
docker compose down -v                             # removes the container and its volume
```

## Rules here

- A migration is never edited once a deployed database has run it: a change is then a new migration. Until the first
  deployment no database keeps these migrations, so one on main is still edited in place (owner, 2026-10-28). Every
  migration has a working `down`, and the test runs up, down to empty and up again (ADR-0067).
- Never lock a busy table (ADR-0055): add a column without a volatile default, build an index `CONCURRENTLY` in a
  migration of its own, add a constraint `NOT VALID` and validate it in a later one.
- Hypertables only gain columns: a type change goes through a new column. No foreign key points at a hypertable.
- Every object is owned by `migrator` (`asMigrator`); app roles own nothing and get only what `0016_grants` names.
- Every table with `principal_id` has row-level security enabled and forced, with its policies; a child references
  its parent by `(parent_id, principal_id)`. No foreign key cascades; append-only tables carry the `append_only`
  trigger. The tests check all of this from the catalog, so a new table that breaks a rule fails CI.
- Names: snake_case, a schema per domain, tables in the plural but for mass nouns (`audit.log`, `system.outbox`). A
  timestamptz ends in `_at`, `_until` or `_time`; a date in `_on`; a USD figure is `numeric` ending in `_usd`; an
  interval is `starts_at` and `ends_at`; a closed set is `kind` or `status`, never `type`. No binary float (IEEE 754),
  `money`, `varchar` or `timestamp` without a time zone. Every foreign key has an index, but one to a small reference
  table listed in the test.
- A value the contract also carries is spelled as the contract spells it (`speed-up`, `spl-delegate`); a value only
  the database knows is snake_case.
- A closed set is a check, not an enum; a missing figure is NULL, never a placeholder zero (ADR-0024). A seed carries
  only a decided value.

## Lessons learned

- None yet.
