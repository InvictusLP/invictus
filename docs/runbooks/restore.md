# Restore

Use when data is lost or corrupted, when the server is gone, and every quarter as a drill (ADR-0073). The objectives
are at most five minutes of data lost and service back within one hour.

1. Decide the target time: the last good moment before the loss, or the latest WAL for a lost server.
2. Provision a fresh server from the infrastructure code (ADR-0063), or stop writers on the current one.
3. Restore Postgres from the Backblaze B2 repository with pgBackRest to the target time, using the encryption key held
   outside the backup provider (ADR-0041).
4. Start the cache Redis empty; the warm-up job refills warm keys from Postgres (ADR-0159). The indexers resume from
   their cursors (ADR-0094).
5. The queue Redis keeps its jobs in its AOF (ADR-0049) only if its disk survived. On a lost server the worker sees the
   epoch mismatch and rebuilds the queue from Postgres before any job runs (ADR-0169); check that it logged the rebuild.
6. Deploy the digest that was running, or the one matching the restored schema (ADR-0067).
7. Check: smoke tests pass, each chain catches up to its head, a sample of operations and ledger rows matches the last
   known state.
8. Record the data-loss window and the time taken; a drill that misses an objective opens an issue.
