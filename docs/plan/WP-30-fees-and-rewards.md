# WP-30: Fees and rewards

- Milestone: 1.0
- Stage: serve
- Tier: complex: charges users and pays credit
- Components: [CS-002](../design/components/CS-002-api.md), [CS-003](../design/components/CS-003-worker.md),
  [CS-015](../design/components/CS-015-transactions.md)
- Needs: [WP-24](WP-24-liquidity-actions.md)
- Delivers: FR-052, FR-111, FR-112, FR-113, NFR-023, US-013
- Constrained by: ADR-0142, ADR-0143, ADR-0144, ADR-0145, ADR-0187, ADR-0188

## Goal

Charge swap, platform and automation fees exactly as reviewed, and run tiers, referrals, cashback, points, quests and
claims, after the legal reading (G-07).

## Scope

In:

- Fee steps in operations to the configured fee address (ADR-0187).
- `GET /v1/me/rewards`, `POST /v1/me/rewards/claims`, `GET /v1/leaderboard`; referrer by `PATCH /v1/me`.

Out:

- Copy-trading ranking (1.2).

## Read first

- [Fees and rewards](../design/fees.md): how each fee is taken on chain, checked, recorded and paid out.
- ADR-0142 to ADR-0145; ADR-0186 (accepted 2026-10-22; open items in gap G-17); US-013; gap G-07.
- `invictus-research/2026-10-swap-fee-sampling`: integrator fees proven per provider, Jupiter `/build` against
  `/order`, the rates' evidence.

## Steps

1. Store the fee schedule as one versioned document and read it once per review with the user's tiers; ADR-0186's
   values.
2. Classify each token's fee category on its refresh tier and freeze it in the review.
3. Quote every provider with its ask (rate minus its own fee), drop those whose fee is above the rate, build the winner
   with its integrator fee to the configured fee address; decode the router call and simulate the exact bytes; the
   balance changes show the reviewed fee and nothing else leaving the user (ADR-0112, ADR-0145).
4. Take the platform fee inside a zap's swap leg, in an atomic batch on embedded EVM wallets, as instructions on Solana,
   or as a fee step after the action is confirmed on a linked wallet (ADR-0142).
5. Write each charge at review; mark it charged from the indexer's transfer to the fee address; reconcile charges with
   the fee addresses' inflows daily to the last unit; none on a failed action; honour per-user exemptions.
6. Credit referral, indirect referral and cashback from confirmed platform charges only, within the rewards cap with a
   referred user's 10% discount for 90 days (ADR-0188); set referrer levels every 30 days; refuse self-referral; points
   from every fee (ADR-0143).
7. Pay a claim from the schedule's minimum automatically in USDC from the capped payout wallet, and mark it `paid`
   only when the on-chain transfer's recipient, asset and amount match, `unknown` while it cannot (ADR-0144,
   ADR-0187); a claim over the cap or the balance waits for the weekly refill.
8. Keep cashback and referral credit off until G-07 closes.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-fee-schedule` | the schedule document, rate, clamp and rewards-cap arithmetic |
| 2 | `feat/data-fee-category` | token fee categories |
| 3 | `feat/transactions-route-fees` | provider fee parameters, router decoders, simulation checks |
| 4 | `feat/transactions-position-fees` | platform fee in zaps, batches and fee steps |
| 5 | `feat/worker-fee-ledger` | confirmation from the indexer, daily reconciliation |
| 6 | `feat/worker-rewards` | credits, levels, totals and ranks |
| 7 | `feat/api-rewards` | routes and claims |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Every fee equals the review to the last unit | unit per class | NFR-023 |
| US-013 | integration | US-013 |
| An automated action pays its strategy's share of what it collected, and nothing when that is under the minimum | unit | FR-052 |
| A fee step to any address but the configured one fails validation | unit | FR-052 |
| Rate, multiplier, rounding, clamp and rewards cap on edge values | unit | NFR-023 |
| Each router decoder on recorded calls with and without our fee | unit | FR-052 |
| KyberSwap and Uniswap routes with our fee on a mainnet fork: the fee address gains exactly the reviewed amount | integration | FR-052 |
| A Jupiter `/build` swap with our fee on a cloned-mainnet validator: the fee vault gains exactly the reviewed amount | integration | FR-052 |
| Reconciliation finds a charge with no transfer and a transfer with no charge | integration | NFR-023 |
| A referral of the user's own account or funding wallet is refused | unit | FR-111 |

## Done when

- [ ] US-013 passes; G-07 answered.

## Security

- Threat rows "A fee step pays an attacker" and the fees and rewards rows of [the threat model](../security/threat-model.md).

## Risks and rollback

- Rollback: fees and rewards are settings; switch off.
