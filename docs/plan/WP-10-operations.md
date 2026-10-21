# WP-10: Operations

- Milestone: 0.1
- Stage: serve
- Tier: complex: it builds, signs through the user and sends transactions
- Components: [CS-002](../design/components/CS-002-api.md), [CS-015](../design/components/CS-015-transactions.md)
- Needs: [WP-04](WP-04-protocol-adapters.md), [WP-08](WP-08-reads-and-live.md), [WP-09](WP-09-session-and-wallet.md)
- Delivers: FR-040, FR-041, FR-044, FR-047, FR-050, FR-051, FR-053, FR-082, NFR-023, NFR-024, NFR-031
- Constrained by: ADR-0110, ADR-0111, ADR-0112, ADR-0113, ADR-0114, ADR-0115, ADR-0117, ADR-0118, ADR-0179, ADR-0183

## Goal

Carry one full operation on Robinhood from request to finality: build and simulate, show the review, take the bytes the
wallet signed after one confirmation, send them through the sequencer and follow their status by the chain's own
signals.

## Scope

In:

- `POST /v1/operations` for `create-position` with zap in, `close` (one position) and `swap`;
  `POST /v1/operations/{id}/confirm`; `GET /v1/operations/{id}`; status over the live connection.
- `packages/transactions`: builders, decoding, validation, the buy-and-sell simulation, nonces, fees, fan-out.
- Robinhood: fees by `eth_feeHistory` plus `NodeInterface.gasEstimateComponents`; private path through the sequencer.
- The recorded full cycle that switches each action on (ADR-0118).

Out:

- Other kinds (WP-24, WP-25).
- Platform and swap fees (WP-30).
- Step-up (WP-23).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): the write
  path measured with real transactions: providers, MEV protection, fee tiers per transaction.
- [CS-015](../design/components/CS-015-transactions.md), [data-flow.md](../design/data-flow.md) "An operation", ADR-0111
  to ADR-0118, ADR-0179; the threat model section "Transactions and signing".
- `invictus-research/2026-10-operations`.

## Steps

1. On `POST /v1/operations`, create the operation id and reserve chain, address and nonce; build the transactions;
   decode them fully; check chain, assets, amounts, recipients and exact approvals; simulate the exact bytes at the
   latest block; answer the review: amounts in and out, minimum received, route, price impact, fees, gas with its L1
   part, simulated balance changes, private or public.
2. Run the buy-and-sell simulation for the tokens involved; block a failed sell or a `suspect` token; fail closed on
   hooked pools not yet checked (ADR-0110).
3. On `/confirm`, decode the signed bytes and compare them with the confirmed review and its bounds; refuse a mismatch;
   store bytes and hash before the first broadcast.
4. Fan the same bytes out through the broadcast channel to Robinhood's sequencer endpoints (ADR-0179).
5. Follow status: submitted until a provider finds the hash; pending; confirmed when included; finalized at `finalized`;
   reorg returns to pending; never dropped until Robinhood's deadline is measured (ADR-0113).
6. Keep a nonce per address and chain; on Robinhood rebroadcast the same bytes, no replacement (ADR-0114).
7. Record a full cycle on mainnet with a small amount for each action and switch it on in the action matrix.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-build` | builders, decoding, validation |
| 2 | `feat/transactions-simulate` | simulation and honeypot checks |
| 3 | `feat/transactions-send` | nonces, fees, fan-out, status |
| 4 | `feat/api-operations` | routes and the live status topic |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A retry never sends a second transaction for one action | crash and timeout tests | NFR-024, US-007 |
| Bytes that differ from the review are refused at `/confirm` | unit | NFR-031 |
| Each kind builds, simulates and settles on a Robinhood fork | fork | FR-041, FR-044 |
| A honeypot blocks the review; no setting lifts it | fork | US-005 |
| Status follows the chain's signals; a reorg returns to pending | fork | FR-050, US-007 |
| Each fee class equals the confirmed review to the last unit | unit per class | NFR-023 |

## Done when

- [ ] 100% of branches in nonce, idempotency and status code (ADR-0016).
- [ ] One small real zap in and close on Robinhood mainnet reach finalized, recorded with hashes in the plan.

## Security

- Trust boundary: transactions and signing. INVICTUS holds no key; the wallet signs only after the user's one
  confirmation (ADR-0111). The plan maps each row of the threat model section to its test.

## Risks and rollback

- A send answer is lost: the outcome is read by hash and nonce before any replacement (ADR-0117).
- Rollback: disable the action in the action matrix; pending operations keep being followed.
