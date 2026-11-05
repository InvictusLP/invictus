# Paying reward claims on Solana: plan

Draft for approval, no code. It moves money and signs. Blocked by #172, #127 and #170.

## Rule

A claim is paid once under retries and crashes, from the capped payout wallet, on Solana only. An unknown result is
reconciled by reading the chain, never sent again blindly.

## States of a claim

`pending` -> `sending` -> `paid` | `unknown`. `sending` is entered in the transaction that stores the signed bytes and
their signature, before the first broadcast. `unknown` is entered when a broadcast has an uncertain answer.

## Pull requests

1. **Claim ledger**: a claim carries an idempotency key (the claim id) and one row per attempt; a unique key on
   (claim, attempt) so two workers cannot send the same attempt. Lease per payout wallet (one payment at a time).
2. **Build and check** (`transactions`): a USDC transfer of the claim's exact amount to the claimant's linked Solana
   wallet, decoded and simulated; the amount, recipient and mint must equal the claim, and the wallet's daily cap holds.
3. **Send**: store bytes and signature, broadcast the same bytes until the blockhash expires, never a second signature
   for the same attempt while the first can still land.
4. **Reconcile**: an `unknown` or expired attempt is looked up by signature on two providers; found final -> `paid`; not
   found past the last valid block height -> a new attempt with a fresh blockhash; ambiguous -> stays `unknown` and alerts.

## What it refuses

A claim over the float; a recipient that is not the claimant's wallet; a second payment for a claim that has a landed
attempt; any send while the kill switch is set.

## Needed

The payout wallet of #170 and its policy, the legal clearance, and the signer's secret location (shared with #128).
