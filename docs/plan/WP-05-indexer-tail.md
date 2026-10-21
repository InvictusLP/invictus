# WP-05: Indexer tail and registry

- Milestone: 0.1
- Stage: extract
- Tier: standard
- Components: [CS-004](../design/components/CS-004-indexer.md)
- Needs: [WP-03](WP-03-chain-transport.md), [WP-04](WP-04-protocol-adapters.md)
- Delivers: FR-007, NFR-011, NFR-015, NFR-016
- Constrained by: ADR-0089, ADR-0091, ADR-0093, ADR-0094, ADR-0095, ADR-0099, ADR-0101, ADR-0158, ADR-0180

## Goal

Follow Robinhood's head for every verified Uniswap v3 and v4 pool, without losing or doubling an event, and mark each
pool with an event dirty with its activity class.

## Scope

In:

- `apps/indexer`: one tail per chain, its cursor, gap fill, reorg handling, halt.
- The registry scan of each deployment from its deployment block (`PoolCreated`, `Initialize`), reading only that
  address, then kept current by the tail.
- Factory and manager verification before a pool is trusted (ADR-0101); token metadata read once.
- Dirty marking and the rolling 15-minute swap rate per pool (ADR-0180).

Out:

- Candles, windows and prices (WP-06).
- Reads at head (WP-07).
- Other chains (WP-14, WP-15).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): head
  sources and cadence, fallbacks fault-tested per chain, the watchdog, Flashblocks, fee history limits.
- [CS-004](../design/components/CS-004-indexer.md), [data-flow.md](../design/data-flow.md) "A chain's tail" and "A
  refresh, by activity", ADR-0093 to ADR-0095, ADR-0180.
- `invictus-research/2026-10-etl-e2e/tools/tail-evm.mjs` and `registry-evm.mjs`: the measured prototype (Robinhood lag
  p50 1.24 s).

## Steps

1. Registry: for each Robinhood deployment, scan creation events from its deployment block in chunks the profile allows;
   insert pools with `pool_ref`, pair, fee or tick spacing and hook; verify the factory; read token metadata once.
2. Tail: Robinhood is below the latency budget, so range-poll `eth_getLogs` from the cursor to the latest head once a
   second, filtered by the deployments' topics; never ask past the head read (ADR-0095).
3. Commit events with the cursor in one transaction; advance the cursor by compare-and-swap on its revision.
4. Every 30 s, re-read logs of blocks that became `safe`; delete an event whose block hash changed and add what is
   missing; recompute dependent rows from the fork (WP-06 supplies the recompute).
5. Halt: when the head stops on every operator, mark the chain halted and stop its clocks; resume from the cursor.
6. For each pool with an event, set its dirty flag and update its rolling 15-minute swap count in Redis; derive busy,
   active, slow from the bounds in `system.settings` (`refresh.activity_bounds`).
7. Publish a per-pool delta for WP-07 and WP-08 to consume.
8. Expose metrics: head lag, events per block, cursor age, reorgs, dirty pools per class.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/indexer-registry` | registry scan, factory verification, token metadata |
| 2 | `feat/indexer-tail` | cursor, range poll, commit by compare-and-swap |
| 3 | `feat/indexer-reorg-halt` | safe re-reads, reorg deletion, halt |
| 4 | `feat/indexer-activity` | dirty marking, activity class, metrics |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A restart in the middle of a block range neither loses nor doubles an event | integration | NFR-015 |
| A reorg replayed from a fork deletes orphaned events and adds the new ones | fork | NFR-015, ADR-0095 |
| A pool created by an unverified factory is never shown | integration | FR-007, ADR-0101 |
| Activity class follows the rolling rate across the bounds | unit | NFR-016 |
| 24-hour live run on Robinhood mainnet | recorded run | NFR-011 |

## Done when

- [ ] The 24-hour run shows head lag within Robinhood's tolerance 99% of the time and zero gaps in the cursor history.
- [ ] The registry count per deployment matches a direct count of creation events at the same block.

## Risks and rollback

- dRPC truncates ranges past the head: the tail asks only up to the head it read.
- Rollback: stop the indexer; the cursor resumes where it stopped.
