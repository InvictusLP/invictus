# Rust indexer engine

The `live-store` feature provides the EVM runner and Solana follower as library entry points.
The `invictus-indexer` binary runs them; no Compose service starts it yet. `evm-shadow` is a separate check.

## Seed and discover

After migrations, set `DATABASE_URL` to the seed connection and run `invictus-indexer seed`
(built with `live-store`). This writes the EVM registry and the Solana programs in one transaction.
Run again after configuration changes. Existing rows keep their settings and removed deployments
become retired. Use the indexer role for normal operation.

On Unix, set both `SOLANA_GRPC_ENDPOINT` (an HTTPS origin) and `SOLANA_GRPC_TOKEN` to
subscribe to confirmed Yellowstone blocks for the seeded programs and watched accounts.
Keep the token in the environment supplied by the secret manager. Omitting both selects
finalized RPC polling. The Yellowstone client requires Unix sockets even for TCP builds,
so Windows uses polling. A partially configured subscription fails closed.

The first run starts at the current finalized block. Earlier swaps are outside its coverage.
The writer recognizes Meteora DLMM and DAMM v2, Raydium CLMM and CPMM, and PumpSwap.
It registers pools, emits token discovery notifications and writes swaps in one block
transaction. The confirmed head can move ahead of the finalized cursor. Reconnects request
the slot after that cursor. The writer checks finalized hashes and fills missing blocks
with `getBlocks` and `getBlock`. A dead or replaced slot causes a rollback of its swaps,
a candle rebuild and a fresh account read for affected state. If that read fails the
previous row and timestamp remain visible until retry. The state table has no stale flag.

The optional `indexer.solana` settings `windowSlots` (64), `windowRows` (50000) and
`finalityTimeoutMs` (60000) bound the confirmed tip. Rerun the seed command after a
window change to update the chain registry. Queue overflow, a stalled finalized head or
a full window returns the writer to finalized replay. The queue holds at most four messages.
The RPC fallback also polls the capped account tail.

The separate bounded signature replay uses `solana::discovery::discover`.
When the program cursor falls outside the page budget, discovery records the inclusive
slot range in `network.quarantine` and resumes from the newest page in the same commit.
Pools missed in that range can be discovered on a later swap. Existing pool cursors
still require continuous history. Failed reads and inconsistent pages advance nothing.
A swap does not establish the pool's age. Only a creation instruction supplies that timestamp.

## Replay

Run from the repository root with workspace dependencies installed. On a shared build host, run each command
through its build gate.

```sh
cargo test --locked -p invictus-indexer --all-features
node apps/indexer/rust/tests/fixtures/generate.mjs live
node apps/indexer/rust/tests/postgres.mjs
```

The Postgres suite seeds another empty database for the Solana stream test. A local gRPC
server sends 20 blocks of 100 swaps at 50 ms intervals using a recorded CPMM event with
distinct test signatures. The test reports the committed count, throughput, overflow and
p95 elapsed microseconds from server send to database commit. The server and writer share
a process. The throughput result includes local transport and database time. It excludes
upstream latency and uses recorded accounts in place of a remote provider.

The generator executes the TypeScript implementation. It updates the enabled deployments and topics in
`src/evm/enabled.json`, seed metadata in `src/process/registry.json`, instruction layouts,
the swap vectors for each configured binding, account and depth cases, and simulator
trace hashes. Regenerate when the TypeScript registry changes. Review the diff before accepting a changed vector.

To replay a seed, use its case and number in both commands. The Rust test reports the full trace on a hash
mismatch. The explicit replay prints the trace even when it matches.

```sh
node apps/indexer/rust/tests/fixtures/simulator.mjs frozen 7
INDEXER_REPLAY=frozen/7 cargo test --locked -p invictus-indexer --test simulator replay -- --exact --nocapture
```

On PowerShell, set `$env:INDEXER_REPLAY='frozen/7'` before running the Cargo command. The `unaudited`
case deliberately expects a missed swap. The `halted` case expects a crash loop.

## Database comparison

The PostgreSQL script starts disposable Testcontainers, migrates a template, and creates separate TypeScript and
Rust databases for each replay. It runs the ignored registration, finalization and transaction tests as the
indexer role. Use this script for those tests. Never point them at a persistent database.

The fresh-database comparison runs the seed binary twice and compares the registry with TypeScript,
including generated IDs and excluding creation timestamps. It replays recorded DLMM, CLMM and CPMM
accounts and swaps, plus a synthetic creation for a recorded DAMM v2 pool. The test supplies mint
owners and block metadata and checks rollback, restart, the tail cap, refusal reasons and outbox counts.

The EVM comparison uses recorded Robinhood logs and the integration suite's synthetic registration, liquidity,
replay and rollback cases. The Solana comparison uses the recorded Raydium CLMM account and transaction with
test mint accounts, slot metadata and clock. The Redis comparison covers the keys after reconciliation.
The Rust-only audit exercise runs in a rolled-back transaction with a separate Redis database.

Every selected row is compared field by field. The comparer preserves the spelling of JSON numbers to avoid
rounding large integers. It reports independent database clock values separately and fails on other differences.

## Log ranges

A chain reads at most `maxRange` blocks of logs at a time, from its entry in the `indexer.evm` setting, or the span in
`src/process/chains.txt` without one. Robinhood starts at 100, which its public nodes accept. Give a node that takes
more a wider `maxRange`, up to `ringSize`. The audit operator is asked for up to `indexer.audit.span` blocks.

When a node names a range limit, the range is split and read whole before the cursor moves. Each child keeps its tip
and, when empty, its midpoint check. A matching header bloom prompts a read by block hash. The width that worked holds
until the chain restarts, and stderr names the operator, the reason and the new range. An invalid request is not a range
limit. It fails the run, and the crash limit halts the chain with the cursor where it was.

## Pools older than the index

A pool created before the first block read has no creation event. When an unknown contract emits, the runner reads its
factory, tokens and tier and asks that factory for the pool, once per group of emitters and pinned to one canonical
block. A listed pool is stored with its events and the cursor in one transaction. Its creation stays unknown,
`observed_block` is the block of its first event read, and `verified_block` with `verified_hash` is the block that named
it. Its depth is `unavailable` (`incomplete-history`). A family whose factory has no reverse listing here (`uniswap/v2`,
`ramses/v2`, `ramses/dlmm`, `metric/omm`, stable `aerodrome/v2`) is still followed only from its creation event, as is a
pool inside a singleton.

The fields come from one `eth_call` of creation code (`evm/getters.rs`) for up to 20 contracts. Each getter gets 100,000
gas and one word of its answer is copied, so a contract decides only its own fields. A request takes at most 15,200,000
gas, 3,000 bytes sent and 7,680 bytes answered. A node that allows less gas is asked for smaller groups, down to one
contract at 950,000 gas. Below that the run ends. A node that no longer holds the block is asked once more at the last
head seen.

- A request that fails is a failure of the node. It ends the run and leaves the cursor before the events.
- A contract that gives no usable answer is not registered. Its logs are skipped and counted in `network.quarantine`
  (`emitter-unanswered`, one row per contract, with the first and last block), and the cursor moves on.
- A foreign contract is skipped. Both kinds are asked again after `rejectedTtlMs`.

`cargo test -p invictus-indexer --test pools` runs these cases on Testcontainers. Docker and Node must be available.

## Runtime boundaries

Supply a bounded chain transport implementing `evm::Endpoint` for each operator. Use `evm::plan` with the
chain's CAIP-2 id for live and audit topics. A pool address alone cannot establish a factory relationship.
`runner::Service` uses separate indexer-role connections for work and renewal. Redis requires an already
connected stream with deadlines. Solana reads use `solana::apply::Reads` and require a lease ownership check.
These interfaces keep the transport, cancellation, runtime settings and clock under the caller's control.
The fixture runs make no live chain calls.

## Followed wallets

One thread per EVM chain (`process/holdings.rs`) reads the Uniswap v3 positions of every address in
`wallet.tracked_addresses` and writes `market.positions`. A pass reads the balance, the ids, each position, its
owner and its pool through Multicall3, all at one block hash, and an older block never overwrites a newer one. It
spends from the same call budget as the chain's tail, and nothing while no wallet is due. A pool first met through
a position is stored only after the factory names it. The `indexer.positions` setting holds how often new wallets
are looked for (`pollMs`), how old a read may get (`refreshMs`), and how many wallets and positions one pass
covers. HyperEVM has no position manager in the official list, so it has no reader yet.
