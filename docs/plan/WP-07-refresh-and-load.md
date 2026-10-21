# WP-07: Refresh and load

- Milestone: 0.1
- Stage: load
- Tier: standard
- Components: [CS-003](../design/components/CS-003-worker.md), [CS-004](../design/components/CS-004-indexer.md)
- Needs: [WP-02](WP-02-database.md), [WP-06](WP-06-transform.md)
- Delivers: FR-023, FR-024, NFR-004, NFR-016
- Constrained by: ADR-0049, ADR-0050, ADR-0058, ADR-0158, ADR-0159, ADR-0169, ADR-0180

## Goal

Keep stored figures within each pool's activity bound, and put every change on Redis as a latest state and a delta, so
the api can serve and push it.

## Scope

In:

- `apps/worker` with BullMQ, the outbox dispatcher and the queue rebuild of ADR-0169.
- The dirty-pool refresher: one Multicall per chain per interval for reserves, balances and depth; busy pools corrected
  at least every 15 s, active within 15 s, slow within 120 s.
- Latest state with revision per topic in the cache Redis and deltas on pub/sub, written after commit.
- The freshness metric per activity class.

Out:

- Provider figures (WP-18; until then they are unavailable).
- The api (WP-08).

## Read first

- [CS-003](../design/components/CS-003-worker.md), [data-flow.md](../design/data-flow.md) "A live update" and "A
  refresh, by activity", ADR-0158, ADR-0159, ADR-0180.

## Steps

1. Create `apps/worker` with one queue per job kind, retries with jitter, a dead-letter queue, and an id derived from
   the outbox key (ADR-0049, ADR-0059).
2. Outbox dispatcher: read undispatched rows in order, enqueue, mark after BullMQ confirms; rebuild a lost queue from
   Postgres before any job runs.
3. Refresher: every interval of its class, take the chain's dirty pools, read them in one Multicall through the
   ingestion channel, write `pool_state` and `pool_depth`, recompute TVL in USD, then clear the flags.
4. Busy pools: apply the amounts of their events to reserves every block (indexer side), and correct with a read at
   least every 15 s.
5. After each commit, write the topic's latest state with its revision to Redis and publish the delta (pool, swaps).
6. Warm-up job: after a Redis restart, refill warm keys from Postgres; count every read-through.
7. Metric: age of stored figures per class against its bound.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/worker-base` | queues, outbox dispatcher, queue rebuild |
| 2 | `feat/worker-refresher` | dirty-pool reads per class |
| 3 | `feat/live-state` | latest state and deltas in Redis, warm-up |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A job delivered twice is applied once | integration | ADR-0059 |
| A lost queue is rebuilt from the outbox before any job runs | integration | ADR-0169 |
| Stored figures stay within each class's bound under a recorded hour of swaps | replay | NFR-016 |
| A delta leaves Redis within 500 ms of its commit | integration | NFR-004 |
| The depth chart is built from the stored ticks of the latest refresh | unit | FR-023 |
| A swap updates the price and forming candle on the topic | integration | FR-024 |

## Done when

- [ ] The freshness metric stays within bound for each class over the 24-hour run of WP-05.
- [ ] Killing Redis and restarting it refills warm keys; reads through Postgres are counted.

## Risks and rollback

- A burst of dirty pools exceeds one Multicall: batches are cut by size (WP-03).
- Rollback: stop the worker; figures go stale with their age and the api marks them so.
