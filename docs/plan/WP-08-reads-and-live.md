# WP-08: Public reads and live updates

- Milestone: 0.1
- Stage: serve
- Tier: standard
- Components: [CS-002](../design/components/CS-002-api.md), [CS-009](../design/components/CS-009-contracts.md)
- Needs: [WP-07](WP-07-refresh-and-load.md)
- Delivers: FR-001, FR-020, FR-024, FR-047, NFR-001, NFR-004, NFR-007, NFR-008
- Constrained by: ADR-0035, ADR-0044, ADR-0046, ADR-0055, ADR-0060, ADR-0072, ADR-0083, ADR-0158, ADR-0159, ADR-0183

## Goal

Serve the first-slice screens from the api: the pool list, a pool, its candles and depth, quotes, the chain status and
one WebSocket per tab, each answer parsed by its contract.

## Scope

In:

- `apps/api` on Fastify with oRPC, implementing these routes of [api.md](../design/api.md): `GET /v1/pools` (chain,
  sort, order, timeframe, cursor, limit), `GET /v1/pools/{chain}/{pool}`, `…/candles`, `…/depth`, `GET /v1/quotes` (swap
  and zap in for Robinhood), `GET /v1/chains`, `GET /v1/live`.
- Hot reads from memory, warm from Redis, cooling and cold from Postgres through Redis with single flight.
- Limits per IP and connection (ADR-0072), RFC 9457 errors, health and readiness.

Out:

- Filters, tabs, search and facets (WP-16).
- Signed-in routes (WP-09 onward).

## Read first

- [CS-002](../design/components/CS-002-api.md), [api.md](../design/api.md), ADR-0158, ADR-0159, ADR-0183.
- `invictus-research/2026-10-orpc-spike`: oRPC with zod 4 and Fastify 5.

## Steps

1. Declare each route's contract in `contracts` (input, output, errors) and generate the OpenAPI document.
2. Implement `GET /v1/pools` with keyset pagination on the sort column and pool id; one query per page (ADR-0055).
3. Implement the pool route from `pool_cards`, `pool_windows`, `pairs` and the other pools of the pair.
4. Implement candles with `interval`, `quote=usd|pair`, `before`, `limit`; load the last day of history on first open
   and queue up to seven days (ADR-0097).
5. Implement depth from `pool_depth`; quotes from local math and simulation through the trusted-read channel, cached for
   at most one block and hedged at p95 (ADR-0087).
6. Implement `/v1/chains` from `network.heads` and `rpc_health`.
7. Implement the WebSocket: subscribe and unsubscribe messages, snapshot with revision, deltas coalesced to ten a second
   per client, a new snapshot on a revision gap, pause after 60 s hidden.
8. Add limits per IP and connection, load shedding and graceful drain; errors as RFC 9457 problems.
9. Read back every field of every route as the `api` role and class it ok, stale, unavailable or missing; commit the
   report (gap G-16, first pass).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-base` | Fastify, oRPC, errors, limits, health |
| 2 | `feat/api-pools` | pool list and pool |
| 3 | `feat/api-candles-depth` | candles and depth |
| 4 | `feat/api-quotes-chains` | quotes and chain status |
| 5 | `feat/api-live` | WebSocket topics |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Every answer parses with its contract schema | contract | ADR-0044 |
| A list page runs a fixed number of queries | integration | ADR-0055 |
| A revision gap gets a new snapshot; deltas are capped at ten a second | integration | NFR-004 |
| Limits refuse with 429 and `Retry-After` | integration | NFR-007 |
| Reads answer within 500 ms at p99 on the slice data | load, local | NFR-001 |
| `GET /v1/pools` sorts by every column of FR-001 | contract | FR-001 |
| A pool URL answers the pool and the other pools of its pair | contract | FR-020 |
| A swap reaches a subscriber of the pool topic | integration | FR-024 |
| A quote returns the best route among providers with its source | integration | FR-047 |
| Each screen opens with at most three api calls | browser | NFR-008 |

## Done when

- [ ] The read-back report shows every field of every route as ok, stale or unavailable with its reason; none missing.
- [ ] The Discover and Workstation screens of the mock runtime render from the real api with no code change beyond the
  client (checked in WP-12).

## Risks and rollback

- A slow upstream blocks the event loop: quotes run in their own bulkhead (ADR-0058).
- Rollback: blue-green deploy returns to the previous digest (ADR-0071).
