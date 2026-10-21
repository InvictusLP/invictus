# CS-003: worker

- Path: `apps/worker`
- Status: Planned, no code yet
- Satisfies: FR-008, FR-009, FR-048, FR-050, FR-054, FR-060, FR-064, FR-066, FR-069, FR-070, FR-072, FR-088, FR-091,
  FR-093, FR-100, FR-101, FR-102, FR-103, FR-104, FR-106, FR-112, FR-117, FR-118, FR-120, FR-128; NFR-013, NFR-015,
  NFR-016, NFR-022, NFR-070
- Constrained by: ADR-0049, ADR-0050, ADR-0058, ADR-0059, ADR-0098, ADR-0107, ADR-0109, ADR-0136, ADR-0149, ADR-0158,
  ADR-0164, ADR-0167, ADR-0168, ADR-0169, ADR-0176, ADR-0177, ADR-0180

## Responsibility

Work that runs off the request path: jobs from the queue, outbox dispatch, wallet backfill, pool history, enrichment,
transaction status, alert evaluation and deliveries.

## Interface

- BullMQ consumers, one queue per job kind, each job described in `contracts`.
- The outbox dispatcher: reads undispatched rows in order, enqueues them, marks them after BullMQ confirms.
- Producers of warm state: write it to the cache Redis with its revision after commit.
- The automation role (ADR-0167): evaluates each user's rules and acts through the signer, off until legal review.
- Copy trading (ADR-0176): stores each published trader's record per period, and decides each trader action once
  per follower: copied through a confirmation or the automation role, or skipped with its reason.
- Refreshes dirty pools within their activity bound, one Multicall per chain per interval, and third-party figures by
  attention tier (ADR-0180); answers the refresh a search queues once per pool.
- Rebuilds a lost queue from Postgres before any job runs (ADR-0169); refreshes exchange rates and the sanctions list.

## Depends on

`contracts`, `core`, `config`, `observability`, `db`, `data`, `chains`, `protocols`, `providers`, `transactions`; queue
Redis, cache Redis.

## Invariants

- Jobs are idempotent, bounded in retries and parked in a dead-letter queue.
- A consumer records what it processed, so a job delivered twice is applied once.
- Third-party values carry their source and maximum age, recorded in `sources` (ADR-0177).
