# worker

`@invictus/worker`: the queue jobs and leased loops: field reads, provider refresh, enrichment, pool history, operation
status and advance, candle repair, outbox dispatch, alerts and housekeeping.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/worker check-types
pnpm --filter @invictus/worker test
```

## Rules here

- `WORKER_ROLES` picks which job kinds and loops a process runs; the `signer` role runs only the job that advances
  operations and is the only process holding the signing credential and its own database role.
- Every job kind is declared once in `@invictus/contracts/internal` (queue, payload, `jobId`, attempts, backoff,
  timeout, dead letter). A job run twice writes the same rows; a malformed or unknown-version payload goes to its
  dead-letter queue. Each job has a test that runs it twice.
- Loops hold a lease row per chain or provider (`system.indexer_lease`, by kind); a lost lease stops the loop.
- The outbox dispatcher derives job ids from the event and marks a row only after the queue confirms it.
- A lost queue is rebuilt from Postgres. Candles are written only outside the indexer's coverage; swaps never.
- Every outside URL (images, metadata) goes through the guarded fetch.

## Lessons learned

- None yet.
