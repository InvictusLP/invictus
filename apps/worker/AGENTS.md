# worker

`@invictus/worker`: the queue jobs and leased loops: field reads, provider refresh, enrichment, pool history, operation
status and advance, candle repair, outbox dispatch, alerts and housekeeping.

Layout: `src/env.ts` (variables), `settings.ts` (its `system.settings` keys, each with a default), `queues.ts`
(every job kind, dead letters), `epoch.ts` (lost-queue rebuild), `lease.ts` (leased loops), `chain-read.ts` (head and
pinned reads), `outbox/dispatcher.ts`, `budget/guard.ts` (provider spend in the cache Redis),
`loops/{refresh,anti-entropy,provider-refresh}/`, `jobs/{fx,candle-repair,pool-history}/`, `main.ts`. A job kind or
loop joins with its own folder and registration in `main.ts`; nothing else changes.

## Commands

```sh
pnpm --filter @invictus/worker check-types
pnpm --filter @invictus/worker test
pnpm --filter @invictus/worker test:e2e   # the process itself, on Testcontainers
```

## Rules here

- Compose runs the worker as three services by role group (`worker-queue`, `worker-loops`, `worker-history`), each
  with its own `WORKER_ROLES`; a role is in exactly one group (`pnpm run check:compose`). Only the loops
  and history groups read the cache Redis (the history group for the spend counters of the provider whose bars fill the
  oldest days). A role without a handler in `main.ts` is in its group but in no service until the handler lands.
- `WORKER_ROLES` picks which job kinds and loops a process runs; the `signer` role runs only the job that advances
  operations and is the only process holding the signing credential and its own database role.
- `/livez` and `/readyz` are served on `HEALTH_PORT` (`probeEnv` in `@invictus/config`, `serveProbes` in
  `@invictus/observability`): ready once the epoch is checked and the schedules are set, while Postgres, the queue
  Redis and, where roles use it, the cache Redis answer.
- Every job kind is declared once in `@invictus/contracts/internal` (queue, payload, `jobId`, attempts, backoff,
  timeout, dead letter). A job run twice writes the same rows; a malformed or unknown-version payload goes to its
  dead-letter queue. Each job has a test that runs it twice.
- Environment: `WORKER_ROLES` (comma-separated job kinds), `DATABASE_URL`, `QUEUE_REDIS_URL`, `CACHE_REDIS_URL` (live
  pool fields, due sets and provider spend; required by the refresh, anti-entropy and provider-refresh roles),
  `INVICTUS_ENV`, and the chains' `RPC_*` endpoints.
  Queue keys start with `{env}:queue`. Tests run on Testcontainers (Postgres and the queue Redis); a test uses a
  database and a key prefix of its own.
- A job id is the contract's `jobId` with the kind in front and percent-encoded, because BullMQ refuses ids that are
  integers or contain `:`.
- Loops hold a lease row per chain or provider (`system.indexer_lease`, by kind); a lost lease stops the loop, within
  `drain_ms` of the last renewal and before the lease can lapse.
- The outbox dispatcher claims a batch (`FOR UPDATE SKIP LOCKED`), enqueues each event under the contract's derived id
  and marks the batch in the same transaction only after the queue confirmed every job; a row that is not a known event
  is parked in the dispatcher's dead-letter queue and the rows behind it go on. After a lost queue it feeds the rows
  dispatched within the rebuild window again.
- A lost queue (the epoch in Redis differs from `system.queue_epoch`) is rebuilt from Postgres before any job runs;
  each job kind says how it is enqueued again, under the same derived ids.
- The `refresh` job, once per chain per tick under the chain's lease, takes the due members within the lookahead, reads
  them in one Multicall pinned to the head block, publishes each pool's read fields once under that block as `readRev`
  and removes a member only if it was not marked again meanwhile. A member whose call or decode failed goes back with a
  doubling delay and is dropped after `max_attempts`; the others are unaffected. Overdue or dropped members are
  reported each pass.
- The `anti-entropy` job, a tick per level (warm, cooling) under a lease per level and chain, reads a page of the
  level's pools in one Multicall pinned to the indexer's watermark block and compares them with the stored fields. A
  difference repairs the pool with the read fields and is recorded in `system.checks` with its mismatches; the pass
  is dropped, writing nothing, when the watermark is missing or moves meanwhile. Mismatches are counted per protocol.
- The `token-metadata` job, a tick per chain, reads the decimals, symbol and name of the next ERC-20 tokens with no
  stored decimals from their own contracts (`readTokenMetadata` of `chains`: as few Multicalls as the limits allow,
  one write per pass) and stores each token that answered; the indexer registers a pool's tokens by address only. A
  symbol or name fills an empty field only, text that is not clean (control characters, over the column) is refused,
  and a token with no valid decimals stays without them until it has failed `max_attempts` times in this process. Read
  path: `tokens_without_decimals_idx`.
- The `pool-fee` job, a tick per chain, reads the fee Aerodrome's factory states (`getFee(pool, stable)`, basis
  points) of the next Aerodrome pools that have no fee of their own and whose stored fee is missing or older than
  `max_age_s`, in one batched call per page, and stores it in `market.pool_fees` (the worker's table; a newer
  observation replaces an older). The factory's global fee changes without an event, so a fee expires and is read
  again; the swap quote uses it only while fresh. A Ramses v2 pair's `fee()` unit is not verified, so its pools are
  not read.
- The `provider-refresh` job, a tick per security provider under the provider's lease, takes the tokens on the chains
  where the provider owns a security field that have no check from it or the stalest, reads them within the batch,
  concurrency and budget, and writes one `asset.risks` row per token and source, cut to the fields the provider owns.
  A token the provider has no answer for is recorded as `unknown` with the reason. A refusal or a server error is
  asked again after a doubling delay (`retry`), `max_attempts` times, then recorded as `unknown`; a rate limit ends the
  pass and counts against no token. Spend is counted per provider and UTC day under `{env}:budget:{provider}:{day}`;
  security calls are not held back by the 90% stop of other calls, only by the daily allowance and the month cap.
- The `discover` job, once per enabled chain (as `network.chains` lists them, with or without an RPC endpoint here) per
  tick (15 s by default), makes one pass over the pools holding the hot or warm
  level, `batch` at a time, keeps the first `k` of each sort in a bounded heap (O(n log k)) and writes
  `{env}:discover:{chain}:all:{sort}` as `{ stamp, poolIds }` with an expiry of four passes. The lists are over the
  1d timeframe and in descending order; a pool without the sort's figure is not on its list.
- The `idempotency-purge` job deletes expired `system.idempotency_keys` once a day, about `batch` rows to a statement,
  oldest first; it never touches a key that has not expired. The worker's only privilege on that table is this delete.
- The `sanctions` job copies the EVM and Solana digital-currency addresses of OFAC's SDN list (`sdn.csv` joined with
  its overflow `sdn_comments.csv`, both read strictly by `csv-parse` and required whole) into
  `compliance.sanctioned_addresses` once a day, each stamped with the time the list was read, and deletes the ones no
  longer listed, in one transaction under an advisory lock. A copy older than what is stored is dropped. A list that
  cannot be read, is cut or malformed, or holds no address fails the job and leaves the stored list as it was.
- The `attention-trim` job, once per chain per tick (a minute by default), drops the expired members of every attention
  level, then walks the members left in pages and enqueues one `pool-history` job per pool that has no history or
  provider candle coverage (the indexer's own coverage does not count); the job id is the pool's, so a pool is not
  queued twice. It holds no lease: two runs only repeat each other.
- The `warm-up` job, every `tick_ms`, checks the marker `{env}:warm:marker` in the cache Redis. A cache that lost its
  keys lost the marker too (a first start has none): a missing marker means refill. The refill writes each pool's live
  fields from `market.pool_state` under its stored revision (a newer live write is never replaced), in pages, at most
  `max_pools` pools a tick. While it runs the marker is `refilling:<owner>:<cursor>`; every change of it is a
  compare-and-set, so a flush or a takeover makes the running refill stop, and only the last page sets `ready`. A pool
  whose state holds no figure gets no key. Candles, prices and watermarks return with the indexer's next flush.
- Candles are written only outside the indexer's coverage, except by the `candle-repair` job: for whole days of one
  pool it removes the stored candles and writes the fold of the stored swaps (within the days they are kept, and
  before the current day, which the indexer is writing), in one transaction, so a second run writes the same rows.
  Swaps are never written. A range that holds history or provider candles is refused: no stored swap backs them. The
  repair and the history fill of a pool each hold the pool's candle lock (`lockPoolCandles`) for their transaction.
  While the indexer has not settled the range the job throws `DeferJob`: the queue runs it again after `recheck_s`
  without spending an attempt, until `max_wait_s` past the settle time, then parks it.
- The `pool-history` job fills a pool's whole days before the indexer's coverage from the pool's logs (Uniswap v3 for
  now; another variant is reported idle): the plan is made again from stored coverage on each run (`plan.ts`), each day
  is read on the backfill channel with the headers of its swap blocks (`logs.ts`), decoded into swaps (`replay.ts`) and
  stored as candles and history coverage in one transaction that also replaces provider bars there (`write.ts`). It
  does nothing until the indexer has recorded coverage. Older days that only a provider's bars could fill are read from
  Codex in windows (`provider-bars.ts`): the hourly and daily bars of a window are stored, with the window as provider
  coverage, only when Codex priced at least one bar of each; a window it does not know is left and asked again by a
  later run. Every call is metered in `worker.provider_budget` (Codex's monthly cap is 0 until the owner sets it from the
  plan, which keeps these reads off), and without `CODEX_API_KEY` the days are left and reported.
- The `wallet-backfill` job (from `wallet.added`, job id the wallet) reads each enabled chain's Uniswap v3 position
  manager: the transfers to and from the wallet name its position tokens, then their liquidity events and transfers give
  its holdings and ledger moves (`holdings.ts`, `ledger.ts`). Reads are paged by `worker.wallet_backfill`. A holding
  whose position is not stored is counted and left out, and a move has no USD value (`unavailable`, the holding
  `partial`) until a price at its block can be vouched for. Each chain is written in one transaction keyed so a repeat
  writes the same rows (`writeBackfill`); a wallet with no history writes nothing.
- The `enrich` job (`token.discovered`; a `pool.discovered` event is ignored) reads what a token declares about itself
  from GeckoTerminal and, on the chains Trust Wallet's assets repository covers, from that file too (description, https
  websites, socials) and, for a Solana token, its creation time and launchpad
  from Jupiter. Each declarer's answer is its own `asset.metadata` row (untrusted text, an older read never replaces a
  newer one) and the creation time fills `created_on_chain_at` only while empty. A source with no figure writes nothing;
  a rate limit, refusal or server error throws so the queue retries; a token not yet stored is retried the same way.
  The queue group has no cache Redis, so the job is bounded by its queue concurrency, not the provider budget.
- The `position-valuation` job, every `tick_s` seconds, values the open holdings of Uniswap-style tick positions
  (`family tick`, EVM, NFT positions) in pages by id from the stored pool state, the position's range and liquidity and
  `asset.prices` (`positionAmounts`, exact bigint: below the range all token0, above it all token1) into
  `portfolio.valuations`, one row per holding. Only an amount that is held needs a price: a stale price makes the
  value `stale`, a missing, disputed or decimal-less one `unavailable` with no value, never 0. Unclaimed fees are not
  in it. The rows of closed holdings are deleted; a holding of another model has no row.
- The `alert-range` job, every `tick_s` seconds, evaluates the enabled `out-of-range`, `back-in-range` and `near-edge`
  rules on `position:` subjects against `portfolio.valuations`. `alert.range_state` keeps whether each rule's
  condition held and moves in the statement that finds the change, so a rule fires once when its condition begins
  (near-edge: in range within `thresholdPercent` of the range's width from an end). The first look stores a baseline
  and notifies nothing; a muted rule or one inside its cooldown moves its baseline and notifies nothing. A
  notification goes to the inbox; a Telegram delivery is stored too when the rule asks for Telegram, outside its quiet
  hours and without a daily digest (the digest job is not built, so such a rule reaches the inbox only). A subject
  that is not an EVM tick position has no valuation and the rule stays silent. A `source-stale` rule on a `pool:`
  subject holds while its chain's `network.heads` row was last refreshed more than `stale_s` seconds ago.
- The `alert-account` job, every `tick_s` seconds, checks the last `lookback_s` seconds: each session after the
  account's first notifies its account's enabled, unmuted `new-login` rules once, and each used `export-key` step-up
  its `key-export` rules once (the event's public id in the notification's payload and a unique index make a repeat
  store nothing); a cooldown never holds one back. The inbox and Telegram delivery rules are those of `alert-range`.
- Every outside URL (images, metadata) goes through the guarded fetch.
- The process starts with `node --import ./src/telemetry.ts` so the instrumentation patches every later import;
  telemetry goes only to the Collector named by `OTEL_EXPORTER_OTLP_ENDPOINT` (Compose sets `http://collector:4317`,
  a bare process falls back to `127.0.0.1:4317`) and is flushed at stop.

## Lessons learned

- None yet.
