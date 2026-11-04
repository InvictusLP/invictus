# worker

`@invictus/worker`: the queue jobs and leased loops: field reads, provider refresh, enrichment, pool history, operation
status and advance, candle repair, outbox dispatch, alerts and housekeeping.

Layout: `src/env.ts` (variables), `settings.ts` (its `system.settings` keys, each with a default), `queues.ts`
(every job kind, dead letters), `epoch.ts` (lost-queue rebuild), `lease.ts` (leased loops), `main.ts`. A job kind or
loop joins with its own folder and registration in `main.ts`; nothing else changes.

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
- Environment: `WORKER_ROLES` (comma-separated job kinds), `DATABASE_URL`, `QUEUE_REDIS_URL`, `INVICTUS_ENV`. Queue keys
  start with `{env}:queue`. Tests run on Testcontainers (Postgres and the queue Redis); a test uses a database and a key
  prefix of its own.
- A job id is the contract's `jobId` with the kind in front and percent-encoded, because BullMQ refuses ids that are
  integers or contain `:`.
- Loops hold a lease row per chain or provider (`system.indexer_lease`, by kind); a lost lease stops the loop, within
  `drain_ms` of the last renewal and before the lease can lapse.
- The outbox dispatcher derives job ids from the event and marks a row only after the queue confirms it.
- A lost queue (the epoch in Redis differs from `system.queue_epoch`) is rebuilt from Postgres before any job runs;
  each job kind says how it is enqueued again, under the same derived ids.
- Candles are written only outside the indexer's coverage; swaps never.
- Every outside URL (images, metadata) goes through the guarded fetch.

## Lessons learned

- None yet.
