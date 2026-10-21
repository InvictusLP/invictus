# WP-24: Liquidity actions

- Milestone: 0.4
- Stage: serve
- Tier: complex: moves money
- Components: [CS-002](../design/components/CS-002-api.md), [CS-015](../design/components/CS-015-transactions.md)
- Needs: [WP-10](WP-10-operations.md), [WP-14](WP-14-evm-chains.md)
- Delivers: FR-042, FR-043, FR-044, FR-045, FR-046, FR-048, US-006
- Constrained by: ADR-0106, ADR-0110, ADR-0111, ADR-0112, ADR-0114, ADR-0115, ADR-0118, ADR-0179

## Goal

Add every liquidity action on every chain and protocol proven so far, each switched on only after its recorded full
cycle.

## Scope

In:

- Single-sided, add, collect one or all, rebalance in one review, close all.
- Private paths per chain (ADR-0179); simulation-bounded public sends on Arc and HyperEVM.
- Per-chain fees and nonces (ADR-0114, ADR-0115).

Out:

- Automation (1.1).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): MEV
  protection proven on Ethereum and BSC, private paths per chain, fee tiers per transaction.
- ADR-0110, ADR-0112, ADR-0114, ADR-0115, ADR-0118, ADR-0179; US-006.

## Steps

1. Add builders per kind and variant: single-sided, add, collect one or all, close all; approvals for the exact amount.
2. Build a rebalance as one operation (close, swaps as needed, reopen) under one review and one confirmation; a fresh
   simulation that leaves the confirmed bounds needs a new confirmation (ADR-0111).
3. Run our own buy-and-sell simulation before every deposit or swap: a failed sell or a `suspect` token blocks, a sell
   tax, mint or freeze authority warns and needs an acknowledgement, a pool with a before-swap hook is shown as not
   checked and blocked; no setting lifts a block (ADR-0110).
4. Send front-runnable kinds only through the chain's private path; on Arc and HyperEVM publicly, bounded by the
   simulated minimum and deadline (ADR-0179); fees and nonces per chain (ADR-0114, ADR-0115).
5. Run fork tests per kind and chain; record a full cycle on mainnet per (chain, protocol, action) (ADR-0118).
6. Switch actions on in the matrix as each cycle is recorded.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-liquidity` | builders |
| 2 | `feat/transactions-private-paths` | per-chain sending |
| 3 | `feat/web-liquidity-actions` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-006: one review and one confirmation for a rebalance; hook failure shown before confirming | fork | US-006 |
| A honeypot blocks a deposit whatever the settings | fork | FR-048 |
| A v4 pool with a `beforeSwap` hook is blocked as not checked | unit | FR-048 |
| A single-sided position opens on a fork | fork | FR-042 |
| Adding to a position keeps its range and id | fork | FR-043 |

## Done when

- [ ] Each switched-on action has its recorded cycle linked in the action matrix.

## Security

- Trust boundary: transactions and signing; threat rows on front-running and hooks.

## Risks and rollback

- Rollback: an action is switched off in the matrix.
