# Referrals, tiers and the leaderboard from fee events: plan

Draft for approval, no code. Rewards are money. Blocked by the fee events of #171.

## Rule

Rewards are a pure function of the stored fee events and the referral tree, so a replay gives the same rows. Amounts are
integers in base units; a share is an integer rate in parts per billion applied to the fee, rounded down; no float.

## Pull requests

1. **Fold** (`data`, pure): from `fee.charged` events and the tree, the direct and indirect shares per referrer, the
   tier by trailing volume (thresholds from settings), and cashback. A property test: folding in any order, or twice,
   gives equal totals (events are keyed, so a replay inserts nothing).
2. **Job** (`worker`): consumes `fee.charged` by event id, writes reward rows in the same transaction as its consumer
   record; `rewards recompute from replayed fee events equal` the stored rows is the Done-when test.
3. **Tree rules**: a self-referral is refused at `claimReferralCode` and in the fold; a cycle is refused; a code is claimed
   once per account.
4. **Leaderboard**: a materialised page per period, rebuilt by the job, read by `listLeaderboard`.

## What it refuses

A reward from an event not seen twice as different; a self or cyclic referral; a share that would make the sum of
payouts exceed the fee.

## Needed

Issue #171, and from the owner: the share rates per level, the tier thresholds and the cashback rule.
