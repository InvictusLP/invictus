# Rust worker

The only executable is `invictus-dispatch-once`. Do not switch production ownership. Migration `0064_worker_jobs`
installs the Postgres queue with legacy ownership. It does not transfer dispatch rights.

## Job inventory

Compare `packages/schemas/src/internal/jobs.ts`, `apps/worker/src/main.ts` and `infra/compose/compose-base.yaml`.
A tick is a recurring BullMQ scheduler. Partial entries describe library code, which still needs a runner.

| Kind | Producer and TypeScript effect | Rust coverage and missing work |
| --- | --- | --- |
| outbox-dispatch | Poll and replay outbox events, park invalid rows | Partial. Bounded transactional intake, no recurring scheduler |
| enrich | Discovery events. Ignore pools, store each token declaration and creation time | Pool no-op ported. Prepared EVM results with retries and isolated Jupiter only. Missing guarded provider I/O and combined Solana results |
| token-metadata | Chain tick reads missing ERC-20 decimals, symbol and name | Missing batched contract reader and failure counter |
| pool-fee | Chain tick reads expiring Aerodrome factory fees | Missing factory call and fee upsert |
| pool-history | Attention trim requests whole days before indexer coverage | Missing log replay, provider windows and locked coverage write |
| candle-repair | Explicit range request replaces candles from retained swaps | No production enqueue site found. Missing settlement gate and transactional refold |
| wallet-backfill | Wallet added event rebuilds holdings and moves | Intake only. Missing paged position events and ledger writer. Compose omits this handler |
| position-valuation | Tick values open tick positions and removes closed valuations | Missing exact position math and paged writer |
| alert-range | Tick evaluates range edges and stale pool sources | Missing state transition and inbox transaction |
| alert-account | Tick checks sessions and key exports | Missing event lookup and deduplicated delivery |
| alert-digest | Tick groups yesterday's notifications by account and title | Missing digest aggregation and delivery |
| refresh | Chain tick reads due fields at a pinned head | Missing cache due sets, batching and retry |
| anti-entropy | Level tick checks chains against indexer watermarks | Missing leased comparison and repair |
| provider-refresh | Provider tick refreshes token risks | Missing spend guard and provider adapters |
| fx | Tick refreshes fiat rates | Missing source selection and rate writer |
| sanctions | Tick replaces the address list from two OFAC files | Missing guarded download, CSV validation and locked replacement |
| idempotency-purge | Tick removes expired keys in batches | Missing bounded delete loop |
| attention-trim | Chain tick trims cache attention and requests history | Missing cache scan and durable history enqueue |
| discover | Chain tick ranks hot and warm pools | Missing paged ranking and cache publisher |
| warm-up | Tick restores live fields after cache loss | Missing marker takeover and revision-aware refill |
| operation-status | Schema only | No TypeScript handler or schedule to port |

The signer mentioned in worker documentation has no queue contract or handler. Startup also checks the Redis epoch,
rebuilds recent outbox jobs, starts probes and installs schedules. Rust lacks that service lifecycle, settings refresh,
lease renewal for loops, provider spend counters and graceful shutdown of consumers.

## Queue boundary and drain

Only `apps/worker/src/queues.ts` constructs production BullMQ queues and workers (BullMQ 6.7.8, ioredis 6.0.0).
API wallet creation and indexer token registration feed `system.outbox`. Indexer `swap` rows lack a recognized
event and go to dead letters. API and indexer cache writes also feed loops indirectly. Keep cache Redis.

Migration `0064_worker_jobs` stores a unique (kind, key) per job. Only enrichment and wallet jobs have outbox IDs.
The queue uses `worker.queue_retention` for age and count limits on completed jobs and a separate failed-job age.
The worker can call `worker_job.sweep` for one bounded page. It cannot delete arbitrary jobs or change ownership.
Run `node apps/worker/rust/tests/migrations.mjs` against the disposable Testcontainers cluster for the migration
round trip, permissions, limits and retention. The unimplemented operation-status role stays disabled and has a
single-attempt ceiling instead of the TypeScript contract's indefinite retry policy.

Complete the missing consumers and scheduler before attempting this drain.

1. Keep ownership with legacy. Inventory all environment queues, schedulers, failed jobs and dead letters.
   Record job IDs and source checkpoints. Stop new manual requests and scheduler registration.
2. Quiesce legacy outbox polling and recurring producers. Stop scheduler creation on restart. Let active producers
   finish, including attention trim. Leave new outbox rows undispatched for the next owner.
3. Drain consumers, including wallet backfill even if absent from Compose. Resolve delayed retries and deferred
   repairs. Reconcile failures and dead letters against durable records. Abort if any work is unaccounted for.
4. Verify zero active, waiting, prioritized, paused and delayed jobs and no remaining schedulers. Shut down all
   legacy workers and prevent restart. The legacy dispatcher does not check the Postgres ownership row.
5. Revoke the legacy role’s table and column UPDATE rights on the outbox. Grant the separate Rust dispatcher only
   the marker update and the exact reads and inserts in `src/dispatch_role.sql`. Transfer ownership under the control
   row lock and verify readiness before starting Rust consumers,
   dispatch and schedules. Reconcile outbox IDs, receipts and pending work before resuming manual requests.
6. For rollback, quiesce Rust first. Drain or reconcile every Rust receipt and pending tick before restoring
   legacy ownership and schedules. Already acknowledged outbox rows will not reappear automatically.
