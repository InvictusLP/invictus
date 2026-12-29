# Rust worker

Do not switch production ownership while required consumers are missing. Migration `0064_worker_jobs`
installs the Postgres queue with legacy ownership. It does not transfer dispatch rights.

## Job inventory

Compare `packages/schemas/src/internal/jobs.ts`, `apps/worker/src/main.ts` and `infra/compose/compose-base.yaml`.
A tick is a recurring BullMQ scheduler. Partial entries describe library code, which still needs a runner.

| Kind | Producer and TypeScript effect | Rust coverage and missing work |
| --- | --- | --- |
| outbox-dispatch | Poll and replay outbox events, park invalid rows | Dedicated SQL runner polls pending rows. PostgreSQL transactions replace the Redis epoch rebuild. |
| enrich | Discovery events. Ignore pools, store each token declaration and creation time | Pool no-op and guarded GeckoTerminal and Trust Wallet declarations. Solana adds Jupiter launchpad and creation time atomically. |
| token-metadata | Chain tick reads missing ERC-20 decimals, symbol and name | Schedules per reader chain, decodes ABI and bytes32 answers and tracks failed reads. Guarded Multicall runner. |
| token-prices | None: no TypeScript process writes prices | Prices each enabled chain from stored pool states and registered stable anchors, through `invictus-data`. Skips pools whose holdings are not known, which is every EVM tick pool today. |
| pool-fee | Chain tick reads expiring Aerodrome factory fees | Schedules per reader chain, builds factory calls and writes fees with freshness checks. Guarded Multicall runner. |
| pool-history | Attention trim requests whole days before indexer coverage | Guarded header-verified swaps, gap planning and daily checkpoints. Optional older Codex bars are missing. They require a credentialed pair-orientation reader and shared cache reservations. |
| candle-repair | Explicit range request replaces candles from retained swaps | SQL runner checks settlement and retention, locks and refolds. No production request producer found. |
| wallet-backfill | Wallet added event rebuilds holdings and moves | Completes the event at once: the indexer finds the wallet's positions, and the role reads each one's history as below. Compose omits the role, which needs an archive RPC. |
| position-valuation | Tick values open tick positions and removes closed valuations | SQL runner pages open holdings, values tick positions and removes closed valuations. |
| alert-range | Tick evaluates range edges and stale pool sources | SQL runner checks edges, baselines, silence and cooldown. Adds safe pair and chain titles. |
| alert-account | Tick checks sessions and key exports | SQL runner checks login and export events and deduplicates deliveries. |
| alert-digest | Tick groups yesterday's notifications by account and title | SQL runner groups daily Telegram digests by title and principal. |
| refresh | Chain tick reads due fields at a pinned head | Schedules due reads, validates v3 fields, publishes by revision and retries failed groups. Guarded pinned Multicall. Needs a cache client. |
| anti-entropy | Level tick checks chains against indexer watermarks | Drops moved watermarks, records v3 checks and atomically acknowledges SQL rows. Guarded pinned Multicall. Needs a cache client. |
| provider-refresh | Provider tick refreshes token risks and pool locks | Scoped leases, guarded GoPlus, Honeypot and GeckoTerminal reads, budget reservations, fallback selection, retries and stale lock preservation. Needs a cache client. |
| fx | Tick refreshes fiat rates | Schedules the provider sequence, selects the first usable JSON answer and stores exact rates. Guarded HTTP runner. |
| sanctions | Tick replaces the address list from two OFAC files | Schedules both files and replaces addresses atomically for complete matching publications unless stale. Guarded HTTP runner. |
| idempotency-purge | Tick removes expired keys in batches | SQL runner deletes oldest expired keys in bounded statements. |
| attention-trim | Chain tick trims cache attention and requests history | Cache trait scheduler trims three levels and enqueues uncovered pools transactionally. Needs a cache client. |
| discover | Chain tick ranks hot and warm pools | Cache trait scheduler ranks eight lists with exact decimals and publishes with expiry. Needs a cache client. |
| warm-up | Tick restores live fields after cache loss | Cache trait scheduler restores revisioned fields with a compare-and-set cursor. Needs a cache client. |
| operation-status | Schema only | No TypeScript handler or schedule to port |

The signer mentioned in worker documentation has no queue contract or handler.

## Processes

Build with `--features dispatch-executable`. The original `invictus-dispatch-once` remains a restricted fixture tool.
`invictus-worker` runs either `WORKER_ROLES=outbox-dispatch` alone or a comma-separated selection of
`position-valuation`, `alert-range`, `alert-account`, `alert-digest`, `idempotency-purge`,
`candle-repair`, `pool-history`, `wallet-backfill`, `enrich`, `token-metadata`, `token-prices`, `pool-fee`, `fx` and `sanctions`.
Startup refuses unknown roles. For a caller implementing `Cache`, warm-up, discover and
attention-trim expose `CacheRole::pass`. Refresh uses `Endpoint::refresh`, and anti-entropy uses
`Verifier::guarded_pass`. Run `risk::Pass::run` once for each of `goplus`, `honeypot` and `geckoterminal`.
The EVM roles require a configured HTTPS RPC endpoint on at least one EVM chain. They read the
existing `RPC_<SLUG>_<TIER>` settings in primary, secondary, free and official order and verify the chain ID.
Unlike the TypeScript transport, they refuse HTTP and redirects and have no persistent circuit breaker.
History and wallet readers check headers serially, limit each scan to 64 MiB of accumulated log data, and
reject removed and out-of-scope logs.
No Redis client is linked. A missing cache or provider adapter must never acknowledge a job.

Use the `INVICTUS_WORKER_DB_` prefix with `HOST`, `PORT`, `DATABASE`, `USER`, `CA_FILE` and `PASSWORD_FILE`.
Use separate restricted logins for dispatch and consumption. The consumer inherits the worker role after cutover.
The dispatcher needs the column privileges in `src/dispatch_role.sql`, including the two-setting view.
Both connections use TLS with host verification. The health listener uses `HEALTH_HOST`, `HEALTH_PORT` and
`HEALTH_TIMEOUT_MS`. During SIGINT or SIGTERM drain, readiness fails and liveness stays up until exit.
A page renews its lease only while the same owner and fence are current. A crash rolls back an unfinished
transaction. An expired final attempt remains dead for inspection. A committed history day survives a retry.

## Position histories

`wallet-backfill` turns the positions the indexer stores for followed wallets into holdings and ledger moves. A
Uniswap v3 position's stored state changes only in a block that holds one of its events, so the role bisects the
archive for those blocks and fetches only their logs: about 25 reads for each event, where a scan of the logs costs
one read for every 2,000 blocks since the contract's deployment. `market.position_histories` keeps the events and the
block they are complete up to. A position is due when its content changed since (the indexer raises `revision` only
then) or when a follower who owns it has no open holding; a later pass reads only the new blocks.

- Reads stop `depth` blocks behind the head, because the ledger is append-only and a reorged event could not be removed.
- A provider error is never taken for a missing position. A changed block without an event, or a last transfer that did
  not go to the present owner, fails the read, which is retried with a growing delay (`attempts`).
- `probes` bounds one pass; a longer history goes on from where it stopped.
- A move is worth its Chainlink price at its block; a token without a feed is worth what the pool's own price at that
  block gives it in the other token. With neither feed the value is `unavailable`. Most feeds are on Ethereum, so an
  archive endpoint for it is needed whatever chain the position is on.
- A holding closes when its liquidity and the principal owed to it reach zero, burned or not, and new liquidity opens
  another. A withdrawal counts when it is collected, and what is collected beyond it is fees. The result is withdrawn
  plus fees minus capital, before gas; it stays unknown when a move has no value or the position arrived or left by
  transfer with liquidity in it.
- `portfolio.days` and `portfolio.totals` are rebuilt from a principal's holdings each time one of its positions is
  stored. A day holds the positions closed on it (UTC). A total is partial while an owned position has no history yet.
- Gas is the fee in the receipt of each transaction that moved the position, L1 data included, split evenly over the
  positions it moved. Only gas the holder paid counts; an unknown fee leaves the net result unknown. Approvals, failed
  transactions and swaps before a deposit are not in it.
- Not covered: a position burned before its first read, a transfer away and back between two reads that changed nothing
  else, and other protocols.

`worker.position_history` in `system.settings` holds these limits.

## Verification

Run `pnpm --filter @invictus/worker exec vitest run --project integration tests/integration/rust-parity.test.ts`
with the Rust workspace toolchain, Node and Docker. The normal worker test suite includes this file.
The suite shares one Testcontainers Postgres and clones the migrated template for each destructive test.
It compares TypeScript outputs without writing fixtures, runs the Rust unit suite and executes the guarded
database tests that are ignored by a standalone Cargo run. The harness checks a fresh database nonce and the
mapped connection addresses before mutation. Regenerate vectors separately with
`node apps/worker/rust/tests/vectors.mjs --regenerate` from the repository root. Biome formats the JSON.

The intentional alert change is limited to titles and their displayed text. An available pair becomes
`AAA/BBB on Base left its range`. A missing or unsafe name, or a label over 120 characters, keeps the generic
title. Digests group on that final title. PostgreSQL and JavaScript collation can differ on equal-count titles.
The Rust queue uses one transaction per outbox receipt and one per SQL job, except for replay day and
risk group checkpoints. Security calls reserve one unit per request atomically before network I/O.
TypeScript records that cost after each group. A crash may leave a conservative reservation until expiry.
Numeric provider percentages round the original decimal digits to six places, avoiding binary conversion.
The TypeScript adapters use JavaScript rounding, which can differ at a half-way value.
The console can aggregate only kind, state and due time. Its existing endpoint has no failed-job detail or
retry or remove actions. The period cursor survives retention of completed tick rows.

## Queue boundary and drain

Only `apps/worker/src/queues.ts` constructs production BullMQ queues and workers (BullMQ 6.7.8, ioredis 6.0.0).
API wallet creation and indexer token registration feed `system.outbox`. Indexer `swap` rows lack a recognized
event and go to dead letters. API and indexer cache writes also feed loops indirectly. Keep cache Redis.

Migration `0064_worker_jobs` stores a unique (kind, key) per job. Only enrichment and wallet jobs have outbox IDs.
The queue uses `worker.queue_retention` for age and count limits on completed jobs and a separate failed-job age.
Tick schedulers call `worker_job.sweep` for one bounded page. The idempotency purge also sweeps the four
event-driven kinds in separate transactions of up to 1,000 rows each. It cannot delete arbitrary jobs or change ownership.
The Vitest suite exercises migration up, down and up again, grants, retry limits and retention.
The disabled operation-status role has a one-attempt ceiling. All other attempt limits match the TypeScript queue.

Connect and verify the cache client and all required consumers before attempting this drain.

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
