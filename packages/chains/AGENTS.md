# chains

`@invictus/chains`: the RPC transport for every chain: endpoints and tiers, circuit breakers, routing and failover,
head feeds, Multicall planning, broadcast and metering.

## Commands

```sh
pnpm --filter @invictus/chains check-types
pnpm --filter @invictus/chains test
```

The Cargo crate under `rust/` verifies Base block commitments and derives log identities. Its caller supplies the
canonical block hash and size-bounded, ordered transaction and receipt envelopes. Interval verification also requires
all planned heights, matching parent links and exact ordered log candidates. Tests replay a recorded Base block
without making RPC calls.

## Rules here

- One transport plans, routes, breaks circuits and coalesces reads; only the most urgent calls are hedged.
- Routing takes the configured priority list, uses the first healthy endpoint, fails over, and fails back after 60 s.
  A breaker (`cockatiel`'s, opened by consecutive faults, one trial call after `openMs`) is kept per provider, chain and
  method class, and a channel's concurrency and queue are its bulkhead; a rate limit or a missing method shuts the class
  for a while without a fault; a fatal answer disables an endpoint for 15 minutes.
- Solana is read through the same transport with `svm/`: `getSlot` at a commitment and `getMultipleAccounts` (at most
  100 keys, base64, one slot, `minContextSlot`; a missing account is `null`, a balance past 2^53 is refused).
- Solana's swap history is read with `getSignatures` (`getSignaturesForAddress`, newest first, `until` the last signature
  handled, at most 1,000), `getTransaction` (the program log lines and the inner instructions with their program
  addresses resolved through the loaded address tables; `null` when the node has none) and `getBlockHash` (the block's
  hash and time without its transactions). Each answer is parsed once and refused if it breaks its own bounds.
- A logs query may filter topic1 to topic3 (`indexed`): each one `null` (any) or an OR list of 1 to 32 values, checked
  before the call, and an answer with a log outside the filter is refused like one outside the range.
- Base proof reads use an independently operated header witness and a guarded body reader. The reader requests
  full transactions and receipts by the witnessed hash, checking block metadata and transaction positions before
  handing the raw consensus inputs to the Rust verifier.
- Multicall plans respect each chain's size and gas caps, with `allowFailure`.
- A broadcast sends the same bytes to every path, private where the chain has one.
- Endpoints come from `registry/`: one optional URL per chain and tier in the environment fragment `chainsEnv`, parsed
  by `@invictus/config`. An endpoint URL is a secret: it appears only in the fetch call, and its value goes in the
  logger's `secrets` list.
- Time and `fetch` are parameters; tests use `tests/fakes` (fake `fetch`, manual clock), never a live endpoint.
- An error never carries an endpoint URL or key; endpoints are named by id. Nothing here reads `process.env`.
- Live, backfill and send have separate budgets; backfill uses the paid tiers only. Calls never multiply: no per-swap
  subscription, no `newHeads` on fast chains, no sub-second poll, and every cheap path keeps a fallback tier.

## Lessons learned

- None yet.
