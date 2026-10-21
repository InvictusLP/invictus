# WP-33: Bridge

- Milestone: 1.0
- Stage: serve
- Tier: complex: moves money
- Components: [CS-002](../design/components/CS-002-api.md), [CS-014](../design/components/CS-014-providers.md),
  [CS-015](../design/components/CS-015-transactions.md)
- Needs: [WP-25](WP-25-wallet-actions.md)
- Delivers: FR-091
- Constrained by: ADR-0107, ADR-0112, ADR-0113, ADR-0118

## Goal

Bridge between chains through the providers of DI-007 within their terms, as one operation.

## Scope

In:

- Operation kind `bridge`; quotes from routing providers; status on both chains.

Out:

- Nothing beyond what is listed under In.

## Read first

- [DI-007](../design/interfaces/DI-007-routing.md), ADR-0107; gap G-08.

## Steps

1. Quote through the providers of DI-007 with the user's address in each request and their attribution, within
   their terms (ADR-0107); nothing ships before G-08 is closed.
2. Decode the source leg and check recipient, chains and amounts against the quote; simulate it (ADR-0112).
3. Show both legs, their costs and the expected time in the review.
4. Follow the source leg to its chain's finality (ADR-0113), then the destination leg to its own; an arrival that
   cannot be proven stays unknown, never done.
5. Enable each chain pair only after a recorded full cycle (ADR-0118).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-bridge` | bridge kind |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A bridge reaches finality on both chains on forks | fork | FR-091 |

## Done when

- [ ] One small real bridge recorded.

## Security

- Trust boundary: transactions and signing, and server to third parties. A provider's status can claim an arrival
  that did not happen: the destination leg is read on its own chain, and unproven stays unknown (ADR-0113).
  Threat-model row "A bridge provider reports an arrival that did not happen" in
  [the threat model](../security/threat-model.md).

## Risks and rollback

- Rollback: switch the kind off.
