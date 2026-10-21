# WP-20: Wallet history

- Milestone: 0.3
- Stage: extract, transform
- Tier: standard
- Components: [CS-003](../design/components/CS-003-worker.md), [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-14](WP-14-evm-chains.md)
- Delivers: FR-070, FR-071, US-009
- Constrained by: ADR-0098, ADR-0102, ADR-0146

## Goal

Backfill a wallet's positions, including those opened and closed elsewhere, into a ledger whose results split exactly.

## Scope

In:

- P3 backfill: open positions by enumeration, closed and v4 positions from logs, one batched `eth_call` per wallet-day
  at the day's boundary block.
- Ledger entries valued at their blocks; gas from receipts; replays of 96 points for closed EVM positions.
- `POST /v1/me/positions/{id}/adjustments`.

Out:

- Solana replays (none until designed, ADR-0098).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): wallet
  backfill measured on a 628-position wallet: Alchemy's Transfers API for discovery, shared day blocks, lazy replays.
- ADR-0098, ADR-0146; US-009.

## Steps

1. Compute day-boundary blocks once per chain and day.
2. Enumerate open positions; find closed ones from logs; cap and prioritize large wallets.
3. Write ledger entries and daily snapshots; value exits at their blocks.
4. Store replays for closed positions.
5. Accept cost-basis corrections as new entries.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/worker-backfill` | P3 jobs |
| 2 | `feat/data-ledger` | ledger and results |
| 3 | `feat/api-adjustments` | correction route |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Results split exactly into fees, price effect and costs | property | ADR-0146 |
| US-009: closed positions valued at their blocks; sixth wallet refused | integration | US-009 |
| A cost-basis correction adds a ledger entry and keeps the old one | integration | FR-071 |

## Done when

- [ ] US-009 passes on a real wallet with past positions.

## Risks and rollback

- Rollback: the ledger is rebuilt from events and snapshots.
