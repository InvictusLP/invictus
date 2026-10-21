# WP-11: Open positions

- Milestone: 0.1
- Stage: transform, serve
- Tier: standard
- Components: [CS-002](../design/components/CS-002-api.md), [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-06](WP-06-transform.md), [WP-08](WP-08-reads-and-live.md)
- Delivers: FR-060, NFR-021
- Constrained by: ADR-0087, ADR-0102, ADR-0180, ADR-0183

## Goal

Show a user's open positions with range state, value and uncollected fees, exact against the contracts, without a call
per user.

## Scope

In:

- `GET /v1/me/positions?status=open` and the position topic on the live connection.
- Positions of the user's wallets found from the position manager's events (the tail) and from operations.
- Value and range state from the pool's swap events; fees from one shared pool read per block while viewed.
- The hourly check of a sample against the contracts.

Out:

- Closed positions and history (WP-20).
- Detail and results (WP-21).

## Read first

- ADR-0102, [pipeline.md](../design/pipeline.md) rows "Positions", `invictus-research/2026-10-selective-indexing`.

## Steps

1. Store positions in `market.positions` and holdings in `portfolio.holdings` when the tail sees a position manager
   event for a user's wallet or an operation settles.
2. Compute value and range state (in, near, out) on each swap of the pool into `position_values`.
3. While a position page is open, read fee growth once per pool per block through the coalescer, shared by every
   position in the pool; at most once a second.
4. Serve the list with value, range state, fees and their states; push changes on the position topic.
5. Every hour, check a sample per variant against the contract; a mismatch marks the variant unverified.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/data-positions` | positions, values, shared fee reads |
| 2 | `feat/api-positions` | route, topic, hourly check |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Value and fees equal the contract within rounding on recorded positions | unit | NFR-021 |
| One and many viewers of a pool make the same upstream calls | integration | NFR-005 |
| A position created outside INVICTUS appears in the list | integration | FR-060 |

## Done when

- [ ] The position opened in WP-10 shows the same value and fees as the contract, read at the same block.

## Risks and rollback

- Rollback: values are recomputed from events; the route can be hidden by a flag.
