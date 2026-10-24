# WP-03: Chain transport

- Milestone: 0.1
- Stage: extract
- Tier: standard
- Components: [CS-010](../design/components/CS-010-chains.md), [DI-002](../design/interfaces/DI-002-rpc.md)
- Needs: [WP-01](WP-01-foundations.md)
- Delivers: NFR-005, NFR-011, NFR-013, NFR-070
- Constrained by: ADR-0058, ADR-0084, ADR-0085, ADR-0087, ADR-0088, ADR-0089, ADR-0090, ADR-0179, ADR-0182

## Goal

Read Robinhood through one transport that probes its endpoints, routes across the provider tiers, coalesces reads into
Multicall, pins them to a block, breaks circuits per provider and counts every call.

## Scope

In:

- `packages/chains`: a custom viem transport with the four layers of ADR-0087 (planner, router, health, transport).
- Robinhood (`eip155:4663`) endpoints: dRPC, Alchemy, the free endpoints that pass the probe, the official one.
- The capability probe script and its committed report for Robinhood.
- Three channels: ingestion, trusted reads, broadcast.

Out:

- Other chains (WP-14, WP-15).
- Broadcast routing to private paths (WP-10 uses this channel).

## Read first

- [CS-010](../design/components/CS-010-chains.md), [DI-002](../design/interfaces/DI-002-rpc.md), ADR-0087, ADR-0088,
  ADR-0182 (tier table).
- `invictus-research/2026-10-rpc-tiers` and `2026-10-rpc-bench`: probe results, dRPC truncation of ranges past the head,
  Multicall size limits (413 above about 1 MB).

## Steps

1. Write the probe (`packages/chains/probe`) that records, per endpoint: log timestamps, archive depth, log range and
   result limits, receipts, `eth_simulateV1`, batch and size limits, WebSocket, block time. Commit the Robinhood report.
2. Build the capability profile type and load it from the report; code picks strategies from the profile only.
3. Planner: cache by finality, single flight, block pinning by hash with `getCurrentBlockTimestamp()` proof (ADR-0088),
   log-range splitting, and a coalescer per (chain, block) that waits 20 to 50 ms, deduplicates and cuts Multicall3
   batches at about 1,000 sub-calls for realtime and 5,000 for backfill, always under 1 MB.
4. Router: the cheapest healthy endpoint per method class, moving down a tier only when every endpoint above is open.
5. Health: a breaker per provider, chain and class moved only by provider faults; `Retry-After` honored; a head-lag
   guard; halt detection when the head stops on every operator (ADR-0089).
6. Transport: keep-alive HTTP and a WebSocket with a heartbeat of three block times; errors normalized into four classes
   without URLs or keys.
7. Count every call with `countUpstream` and write daily totals to `network.rpc_usage`.
8. Expose `readContract`, `multicall`, `getLogs`, `getBlock`, `subscribeHeads` per channel.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/chains-probe` | probe script, profile type, Robinhood report |
| 2 | `feat/chains-planner` | cache, single flight, pinning, range splitting, coalescer |
| 3 | `feat/chains-router-health` | tiers, breakers, halt detection, error classes |
| 4 | `feat/chains-meter` | call counting and daily totals |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| One viewer and 1,000 callers of the same state at one block make the same upstream calls | unit with a fake endpoint | NFR-005 |
| A pinned read whose timestamp differs from the block header is retried on the next tier | unit | ADR-0088 |
| A provider fault opens only its breaker; a stopped head on every operator halts the chain, no failover | unit | NFR-013, ADR-0089 |
| A Multicall batch never exceeds 1 MB; a 413 splits the batch | unit | ADR-0087 |
| Errors and logs never contain an endpoint URL or key | unit | ADR-0087 |
| Probe against Robinhood mainnet | recorded run | ADR-0084 |
| Every upstream call is counted by chain, provider, method and path | integration | NFR-070 |
| Head lag per chain is exported as a metric | integration | NFR-011 |

## Done when

- [ ] The Robinhood probe report is committed with its date and every endpoint's passing method classes.
- [ ] Fault-injection tests pass: timeouts, 429 with `Retry-After`, wrong-block answers, truncated log ranges.
- [ ] A one-hour run against mainnet shows every call counted by provider, method and path, and its cost in dollars.

## Risks and rollback

- A free endpoint silently answers stale or wrong state: it serves only the classes its probe passed, archive never
  unless it equals the primary.
- Rollback: the transport is a library; callers pin its version within the workspace.
