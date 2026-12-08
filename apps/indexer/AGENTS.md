# indexer

`@invictus/indexer`: follows each chain's head, decodes the events of verified pools, and writes what events carry:
swaps, positions, candles, windows, pool state and warm Redis keys. It reads chains only through `@invictus/chains`,
calls no other third party and serves no client.

## Layout

- `config.ts` names the chains, the protocols and the enabled (chain, protocol, variant) pairs; `src/main.ts` loads the
  environment, builds the registry and fails at start on any unknown reference.
- `src/env.ts` is the only file that reads `process.env`; it composes the fragments of the packages it uses.
- `src/engine/` is the framework. It knows no chain and no protocol by name and imports nothing under `src/chains/` or
  `src/protocols/` (`pnpm run boundaries` holds this).
- `src/engine/runtime/state.ts` is the pure reducer of a chain's state (`booting`, `catching-up`, `live`, `polled`,
  `halted`, `draining`; no paused state). `supervisor.ts` restarts a runner with jittered backoff and halts the chain
  at the crash limit; `shutdown.ts` drains; `lease.ts` waits for a chain's lease, renews it and aborts the work when it
  is lost or no renewal was confirmed in time. Backoff, the crash limit and window, the drain timeout and the lease
  times are the `indexer.runtime` setting (`settings.ts`), never constants. Clock and randomness are parameters.
- `tests/sim/` is the deterministic simulator: a virtual clock, a seeded RNG, a simulated chain, provider and storage.
  A run is asserted on its serialised trace, never on logs; a failing seed replays the run exactly.
  `tests/invariants.ts` holds I1–I9 as functions over plain data.
- `src/engine/reorg/` finds the fork point from the hashes of the blocks the indexer committed (`committed.ts`,
  `fork.ts`); a block that held no rows is never taken for canonical, and past the fork bound the chain halts.
  `src/engine/store/rollback.ts` undoes the blocks above it in one transaction.
- `src/engine/runner.ts` runs one chain under its lease: range → parent-hash link (a break is a reorg: fork search,
  rollback) → handlers → one flush transaction → Redis → audit queue. A chain never followed starts at its head.
  `src/indexer.ts` builds each chain's dependencies from the environment and `src/main.ts` starts them; the settings
  keys are `indexer.runtime`, `indexer.follow`, `indexer.audit` and `indexer.engine` (`src/settings.ts`).
  Pools come from `market.pools` (`store/directory.ts`) and their state from `market.pool_state` (`store/load.ts`).
  A creation event registers its pool before the batch is flushed (`store/register.ts`): the registry accepts it only
  from the deployment's own contract, and the pool's tokens, provisional pair and hook are found or inserted with it.
  Each token the registration inserts for the first time gets a `token.discovered` outbox row in the same transaction
  (with the block hash of its pool's creation on an EVM chain; a Solana registration reads accounts at a slot and names
  no hash), which starts the worker's enrich job; a replay or a token already stored adds none.
  A reorg past the creation deletes the pool with its state. A swap of a pool without a row is counted and
  skipped, never stored. A pool whose tokens have no known decimals keeps its swaps without candles; the runner folds
  its candles from those swaps (`store/refold.ts`) when the directory shows the decimals, which only the worker's
  metadata read sets.
- A constant-product pool (`reserve` family) is a swap that carries the reserves it left: its price is
  `reserve1 / reserve0`, its liquidity for the activity rules is `⌊√(reserve0 · reserve1)⌋`, and it registers with no tick
  spacing (`grid_mismatch` refuses a tick pool without one and a reserve pool with one).
  A Solidly pool announced as stable (Aerodrome and Ramses) is registered with `market.pools.curve = 'stable'` and
  `extra.curve = 'stable'`; its reserves are not its price, so each of its swaps carries its own execution price
  (token1 per token0 in base units, 128.128, floored), its candles are priced by the swap's amounts and the activity
  rules apply no liquidity move to it. A one-sided swap has no execution price: its candle price is left out. Aerodrome's
  creation event names the curve, so its stable pools are taken; a Ramses v2 pair's creation event does not, so its stable
  pairs (read with `stable()` at creation) and any pool the indexer did not see created are still refused.
- A bin pool (`bin` family) is a swap that carries the bin it left active: its price is the bin's
  (`binPrice(activeBinId, binStep)`, the contract's 128.128 power), it registers with a bin step and no tick spacing, and
  the pool state and swap row store `active_bin_id`. Its reserves, liquidity and distribution are unknown (`null`, never
  zero) until the bin events are indexed, so the activity liquidity rule does not apply to it.
  Infinity Bin (`protocols/pancake/infinity-bin.ts`) is the first bin variant: it follows `Initialize` and `Swap` of
  the pool manager and reads no pool with a hook.
  Ramses DLMM (`protocols/ramses/dlmm.ts`) follows `LBPairCreated` and the pair's `Swap`, which is emitted once for
  each bin a swap walks; it follows only pairs whose creation it saw.
- A tick-spacing pool's liquidity distribution is `market.pool_depth`, the indexer's alone. Mint, Burn and
  ModifyLiquidity handlers emit liquidity changes; the flush stores each in `market.pool_depth_changes` (keyed by pool,
  block and log index) and folds only the changes that were new into the pool's points (`store/depth.ts`), so a replay
  changes nothing. The log keeps the blocks a reorg can reach; a rollback deletes the changes above the fork point and
  takes them back out of the points. A change older than that window is not stored (a repair of it could count twice).
  A distribution over the stored size is `unavailable` and stays so.
- A batch's swaps and candles are published to Redis after the commit (`publish/swaps.ts`), and a rollback trims the
  swap stream above the fork point. A failure there is not repeated by following the chain, so at start the runner
  publishes again what Postgres committed for the pools that changed in the last fork-bound blocks and drops live data
  above it (`publish/reconcile.ts`); every write is revision- or id-guarded, so running it twice changes nothing.
  A rollback and an audit deletion also write `market.pool_invalidations` in their own transaction (a pool and the
  earliest block its live data is wrong from; a null block is a rebuild of the whole stream, and wins over a block).
  `reconcileLive` drains the table for every pool whatever its age or whether it still exists, in one read and
  pipelined Redis commands, publishes a reset per pool and clears each debt only as it was read, so a Redis failure
  repeats the repair at the next start and a debt that grew meanwhile stays.
- The indexer records where it has seen a pool's swaps whole in `market.candle_coverage` (source `indexer`, basis
  `swap`), in the flush that stores them: per pool and resolution one row that starts at the first bucket after the
  pool's oldest stored swap and grows to the bucket of the last (`candles/coverage.ts`). The worker's history and
  provider rows are its own: row-level policies split the table by `source`, and it refuses overlapping ranges.
- `src/engine/audit/` keeps the flushed ranges in a bounded queue (the oldest move to a counted re-check when it is
  full), compares a range with another operator's logs and confirms each difference by receipt before it repairs or
  deletes (`queue.ts`, `compare.ts`, `range.ts`). Repairs go through the flush. A stored swap the other operator
  lacks is removed only when its block is past the reorg window (`store/remove.ts`: one transaction that also refolds
  its candles and rewinds a pool state it fed); a nearer one is reported as held and left.
  The first block of the oldest range still owed (held, or waiting to be read again) is the checkpoint `audit_held`
  (`audit/owed.ts`), saved after each audit step; a start reads that range again from there to the head, so a restart
  forgets nothing.
- Solana is not log-driven: `src/chains/solana/tail.ts` follows a capped, hottest-first set of accounts in batches of
  100 (⌈n/100⌉ reads per poll), reports the accounts whose bytes changed and, after consecutive failed polls, runs
  degraded on a smaller set until a read succeeds (`indexer.solana` setting).
- `src/chains/solana/runner.ts` is one Solana chain under its lease: it follows the watched accounts, hands each change
  to an idempotent `apply` and reports `degraded` and `live`; a failed read is reported and retried, a failed `apply`
  ends the run for the supervisor to restart (a restarted tail reports every account again, so a replay writes the same
  rows).
- Solana swaps come through a `SwapSource` (`src/chains/solana/source.ts`): the polling one reads a pool's new
  signatures after a cursor (`swapPage` per read, at most `swapPages` reads; more new than that sets `gap`, which a
  history read repairs), then each successful transaction oldest first at finalized commitment, and one block read per
  slot that held a swap for the hash and time the row is keyed by. If the transaction, block hash or time is missing,
  the poll stops before that signature and the existing bounded retry reads it again. `swaps.ts` uses the protocol
  decoders, so the same transaction gives the same rows live, in backfill and in replay. An event it cannot store (a
  token transfer fee, a mint that is not the pool's) is reported as refused. The place of a swap inside its slot is not
  read.
- `src/chains/solana/state.ts` turns a pool account into its `market.pool_state` row: block number and revision are
  the slot, block time is when it was read. A tick or price-range pool (Raydium CLMM, Meteora DAMM v2) keeps
  `sqrt_price` as Q96 (Q64.64 shifted left 32 bits, exact), a bin pool its `active_bin_id` with the step in `extra`, a
  constant-product pool its vaults less the fees it holds. What a protocol has no figure for stays null, and a
  compounding DAMM v2 pool or one whose accounts cannot be decoded gives a reason, never a row. A Raydium CLMM row
  keeps its trade fee (`fee_ppb`, from its config, one batched read for the changed pools) and in `extra` its status,
  open time, fee mode, dynamic-fee flag and tick spacing. A DAMM v2 row also keeps its base fee (`fee_ppb`) and in
  `extra` the price range, activation, status, token flags and fee mode a quote needs.
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:a1279f5b69443b14e48f0307e43e12959a4e4d36358faa65d62064dbbdbf755c -->

- `src/chains/solana/store.ts` stores swaps with the checkpoint in one transaction (`chainTx`) with the pool's
  checkpoint (scope the pool account, hash the cursor signature): the signature and the ordinal key a row, a replay
  inserts nothing, and the sender and fee the event did not state stay null. A stated square-root price is stored as
  Q96; a missing square-root price stays null. Bin-swap candle pricing is derived from the active bin ID and the pool's
  bin step. A swap with no price, and a swap of an unregistered pool, are refused before any write: one unpriced
  row would stop the candles of its minute.
- `src/chains/solana/apply.ts` is what the account tail's `apply` does: a changed pool account gives its latest state
  (one statement) and a read of that pool's new swaps from the cursor held in its checkpoint, so calls grow with
  activity and not with the pools followed. It follows Raydium CLMM and CPMM and Meteora DLMM and DAMM v2 pools. A CPMM
  pool's account changes with every swap (the fees it holds are in it), so its two vaults and its config are read
  once for the changed pools, not tailed: its state is the vaults less held fees, and its swap carries the reserves it
  left, derived from the event (`reservesAfterSwap`) and checked to the unit against the next swap of the pool (a
  liquidity change between two swaps, such as a locked position's fee harvest in the same transaction, moves the vault
  by itself). An output-fixed swap, or one with a token transfer fee, is refused, never priced by a guess. Its state row
  also keeps the trade fee (`fee_ppb`) and, in `extra`, the status, open time, token programs and creator fee settings a
  quote needs.
- `src/chains/solana/depth.ts` stores a changed Raydium CLMM or Meteora DLMM pool's distribution in `market.pool_depth`
  (grid `ticks` or `bins`, revision slot × 2^32), at most once per `depthRefreshMs` per pool. The pool's bitmap and its
  extension account give the arrays that exist; their addresses are derived (`@solana/kit`), read in batches of 100 and
  folded into points: net liquidity per initialised tick, or the amounts of X and Y in each non-empty bin (with the
  active bin id). A pool with more arrays than `depthMaxArrays`, a missing or undecodable account, a tick or bin with
  limit orders, a tick with no net (a quote must cross it), points over the stored size, or (DLMM) arrays beyond the
  pool's own bitmap, whose extension layout is not verified, is stored `unavailable` with its reason, never a partial list.
- `src/chains/solana/chain.ts` composes the Solana chain for the supervisor, and `indexer.ts` runs it when
  `INDEXER_CHAINS` names the Solana chain id (it is not an EVM module of the registry, so no other setting selects it):
  pools followed at `confirmed`, swaps read at `finalized`, one lease for the chain.

<!-- /coderabbit-ai-generated:v1 -->
- Unit tests sit beside their source; a test that does real I/O goes in `tests/integration/`.

## Commands

```sh
pnpm --filter @invictus/indexer check-types
pnpm --filter @invictus/indexer test

# Run the indexer (DATABASE_URL, CACHE_REDIS_URL and the RPC_<CHAIN>_<TIER> endpoints from the environment).
pnpm --filter @invictus/indexer start

# Soak: run it against the configured chains for N hours and print head lag, batch time and the peak size of every
# bounded structure (exit 1 when one passed its capacity or a chain ended halted). Local stack only.
pnpm stack up -d --wait && DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus pnpm --filter @invictus/db migrate
INVICTUS_ENV=local DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus CACHE_REDIS_URL=redis://127.0.0.1:6390 \
  RPC_ROBINHOOD_PRIMARY=… pnpm --filter @invictus/indexer soak -- --hours 24
# Without a reachable node, `node tests/fakes/node.ts --port 18545` serves a synthetic chain to point the endpoint at.

# Failover of the Solana tail: follow the given accounts for N seconds through two public endpoints, fail the first for
# a window and print the failed polls, the longest gap between good polls, which endpoint served each phase and any
# read that went back in slots (exit 1 on a failed poll or a regression). Nothing is written.
pnpm --filter @invictus/indexer solana-failover -- --accounts <key>,<key> --seconds 90 --outage-at 20 --outage-for 30

# Diff a block range of stored swaps against another operator: point the endpoint variables at that operator.
DATABASE_URL=… RPC_ROBINHOOD_SECONDARY=… pnpm --filter @invictus/indexer verify-range -- \
  --chain eip155:4663 --from 1000 --to 2000

# Recorded Base shadow smoke. Use the pinned Linux x86-64 framework binary and the built proof executable.
# Set absolute RINDEXER_BIN, BASE_PROOF_BIN and BASE_SCRATCH. Create BASE_SCRATCH on the home disk first.
unshare --user --map-root-user --net sh -ec \
  'ip link set lo up && exec pnpm --filter @invictus/indexer shadow-base "$@"' \
  sh "$RINDEXER_BIN" "$BASE_PROOF_BIN" "$BASE_SCRATCH"
```

The shadow smoke compares the recorded event values with the committed ABI decoder. A verified empty Mint filter
produces no rows and advances the scratch cursor. Omitting a committed event rejects the interval and leaves no
scratch cursor. The smoke cleans its scratch subdirectory on exit.

## Rules here

- `/livez` and `/readyz` are served on `HEALTH_PORT` (`probeEnv` in `@invictus/config`, `serveProbes` in
  `@invictus/observability`): ready once each chain has started or has a confirmed standby lease response, while Postgres
  and the cache Redis answer and no chain has halted in a crash loop. Readiness does not prove this replica is actively
  indexing.
- Handlers are synchronous and deterministic and never read the chain: the engine loads each touched pool once per
  batch and the handlers change it in memory.
- A pool counts only once its factory verifies it.
- A Base shadow job runs a pinned executable in a fresh directory and an isolated network with loopback only.
  Its RPC bridge accepts one fixed block and filter. It releases logs only after the commitment verifier
  acknowledges the exact result, then requires successful child exit. The deadline signal also reaches the
  candidate read. On failure the job reaps its subprocesses. Domain writes use the fenced engine.
- A chain is owned through a lease row renewed every 5 s for 15 s; the checkpoint compare-and-set is the second fence.
  A holder stops 10 s after its last confirmed renewal. A new holder moves the checkpoint's revision once
  (`takeCheckpoint`), after which a writer that read the old revision fails its next flush with `CasError`; between the
  lease being taken and that call, such a writer can still flush once.
- Postgres first, in one transaction with the cursor, the events and the outbox; Redis after the commit.
- Each runner has its own abort signal; repeated crashes halt that chain with an alert, not the process.
- Provisional (pre-confirmation) values go to Redis only, never to Postgres.
- It never reads pool state on a timer, fetches token metadata, tracks attention or signs.
- One folder per chain under `chains/` and per protocol under `protocols/`; adding one touches only its folder and its
  registration.
- The process starts with `node --import ./src/telemetry.ts` so the instrumentation patches every later import;
  telemetry goes only to the Collector named by `OTEL_EXPORTER_OTLP_ENDPOINT` (Compose sets `http://collector:4317`,
  a bare process falls back to `127.0.0.1:4317`) and is flushed at stop.

## Lessons learned

- None yet.
