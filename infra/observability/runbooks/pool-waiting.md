# Pool waiting

**Alert:** PoolWaiting: a request has waited for a database connection for 5 minutes (a ticket).

## Check

1. In use against the pool's size: `invictus_pg_pool_in_use` next to `invictus_pg_pool_waiting`.
2. The statements holding connections longest: the top-statements query in `infra/runbooks/measure.md`.
3. A transaction left open: `pg_stat_activity` rows in `idle in transaction`.

## Act

- A slow statement: give its read path the index it needs.
- A transaction that holds a connection while it waits for something else: shorten it.
- Only then, size the pool; a pooler waits until a measurement asks for it.
