# Rust indexer engine

The `live-store` feature provides the EVM runner and Solana follower as library entry points.
The `invictus-indexer` binary runs them; no Compose service starts it yet. `evm-shadow` is a separate check.

## Seed and discover

After migrations, set `DATABASE_URL` to the seed connection and run `invictus-indexer seed`
(built with `live-store`). This writes the EVM registry and the Solana programs in one transaction.
Run again after configuration changes. Existing rows keep their settings and removed deployments
become retired. Use the indexer role for normal operation.

With Solana selected in `INDEXER_CHAINS`, discovery follows finalized signatures of active programs.
It checks outer and inner swap and creation instructions against the pinned IDLs, including loaded
addresses. It makes no program account scan. A fresh start reads one signature page per active
program (four by default). For each program it reads one transaction per successful signature,
up to `swapPage`. For U unknown pools and A distinct mint and CPMM configuration accounts,
it makes ceil(U / 100) + ceil(A / 100) account reads and one block read per distinct candidate
slot. These counts exclude retries and the separate account tail. RPC concurrency uses
`swapConcurrency`. Subsequent polls must find the previous signature within `swapPages`.

The first signature page pins its oldest signature until the first commit. Missing transactions,
accounts, blocks or time hold that program's cursor. A gap requires restoring access to the
missing signatures or increasing the page budget. A pool that fails decoding or has an unsupported
mint owner is counted by reason. Each program commits new pools, pairs, tokens, outbox events,
swaps and checkpoints together. The account tail still follows at most `maxTailed` pools.
Discovery starts at the first page and does not backfill inactive pools.

## Replay

Run from the repository root with workspace dependencies installed. On a shared build host, run each command
through its build gate.

```sh
cargo test --locked -p invictus-indexer --all-features
node apps/indexer/rust/tests/fixtures/generate.mjs live
node apps/indexer/rust/tests/postgres.mjs
```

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

## Runtime boundaries

Supply a bounded chain transport implementing `evm::Endpoint` for each operator. Use `evm::plan` with the
chain's CAIP-2 id for live and audit topics. A pool address alone cannot establish a factory relationship.
`runner::Service` uses separate indexer-role connections for work and renewal. Redis requires an already
connected stream with deadlines. Solana reads use `solana::apply::Reads` and require a lease ownership check.
These interfaces keep the transport, cancellation, runtime settings and clock under the caller's control.
The fixture runs make no live chain calls.
