# WP-30: Fees and rewards

- Milestone: 1.0
- Stage: serve
- Tier: complex: charges users and pays credit
- Components: [CS-002](../design/components/CS-002-api.md), [CS-003](../design/components/CS-003-worker.md),
  [CS-015](../design/components/CS-015-transactions.md)
- Needs: [WP-24](WP-24-liquidity-actions.md)
- Delivers: FR-052, FR-111, FR-112, FR-113, NFR-023, US-013
- Constrained by: ADR-0142, ADR-0143, ADR-0144, ADR-0145

## Goal

Charge swap, platform and performance fees exactly as reviewed, and run tiers, referrals, cashback, points, quests and
claims, after the legal reading (G-07).

## Scope

In:

- Fee steps in operations to the multisig fee address.
- `GET /v1/me/rewards`, `POST /v1/me/rewards/claims`, `GET /v1/leaderboard`; referrer by `PATCH /v1/me`.

Out:

- Copy-trading ranking (1.2).

## Read first

- ADR-0142 to ADR-0145; US-013; gap G-07.

## Steps

1. Read the rates once per review with the user's tier: the swap fee inside the route provider's integrator fee or as a
   fee step, the platform fee per open and close, the performance fee capped at realized profit (ADR-0142).
2. Send a fee step only after the step it belongs to is confirmed, only to the configured fee address and only for the
   reviewed asset and amount; none on a failed action; honour per-user exemptions (ADR-0145).
3. Compute tiers from lifetime volume, cashback and referral shares (direct and indirect), and the referral code that is
   also the handle (ADR-0143).
4. Award points from fees paid times the tier's multiplier and quest bonuses; publish the leaderboard from a stored
   snapshot with pseudonymous ids, an opt-out and paging by rank.
5. Create a `pending` payout record for a claim of at least $25; mark it `paid` only when a worker job proves the
   maintainer's transaction pays its recipient, asset and amount, `unknown` while it cannot (ADR-0144).
6. Keep everything off until G-07 closes.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/transactions-fees` | fees |
| 2 | `feat/worker-rewards` | totals and ranks |
| 3 | `feat/api-rewards` | routes |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Every fee equals the review to the last unit | unit per class | NFR-023 |
| US-013 | integration | US-013 |
| A position closed at a loss pays no performance fee | unit | FR-052 |
| A fee step to any address but the configured one fails validation | unit | FR-052 |

## Done when

- [ ] US-013 passes; G-07 answered.

## Security

- Threat row "A fee step pays an attacker".

## Risks and rollback

- Rollback: fees and rewards are settings; switch off.
