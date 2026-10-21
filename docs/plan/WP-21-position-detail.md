# WP-21: Position detail

- Milestone: 0.3
- Stage: serve, render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-20](WP-20-wallet-history.md)
- Delivers: FR-028, FR-061, FR-062, FR-063, FR-072, US-008
- Constrained by: ADR-0098, ADR-0102, ADR-0146, ADR-0163, ADR-0180

## Goal

Show a position's timeline, live result against holding, range on the chart and its replay.

## Scope

In:

- `GET /v1/me/positions/{id}`; `?status=closed`; ranges on the chart and depth.

Out:

- Share cards (WP-29).

## Read first

- ADR-0146 (the ledger and the split), ADR-0098 (prices at a block, replays); US-008.

## Steps

1. Build each position's ledger: deposits valued at their block, fees valued when collected, a position received by
   transfer at its value then; gas and fees paid to INVICTUS as costs (ADR-0146).
2. Serve `GET /v1/me/positions/{id}` and `?status=closed`: the timeline of deposits, collections and withdrawals, fees
   over time, share of time in range and realized fee APR, each value with its state.
3. Split the net result exactly into fees earned, price effect and costs, against the deposited amounts valued at the
   same moment.
4. Push the live result on the position topic from the pool's swaps, sharing the pool reads of WP-11 (ADR-0180).
5. Draw the ranges on the chart and the depth; on EVM, replay a closed position from the 96 prices stored when it
   closed; a closed Solana position shows no replay (ADR-0098).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-position-detail` | route |
| 2 | `feat/web-position-detail` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-008: values match contracts; breakdown adds up | integration, browser | US-008 |
| A closed EVM position's replay is read once and never again on view | integration | FR-072 |
| The range and positions draw on the chart and the depth | browser | FR-028 |

## Done when

- [ ] US-008 passes.

## Risks and rollback

- Rollback: the detail is a read; hide the screen.
