# Outbox age

**Alert:** OutboxAge: the oldest undispatched outbox row is older than 30 s for 2 minutes.

## Check

1. Is the dispatcher running in the worker: its log line per batch.
2. Does the Redis queue accept writes (`noeviction` refuses when full).
3. Is one row failing repeatedly.

## Act

- Dispatcher stopped: restart the worker; job ids derive from the row keys, so a replay adds no duplicates.
- Queue full: drain or raise its memory limit.
- A bad row: fix its payload cause; do not delete the row.
