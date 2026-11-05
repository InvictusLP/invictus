# Platform fee inside each operation: plan

Draft for approval, no code. It moves money. Blocked by the operations pipeline (#128) and the fee addresses (#170).

## Rule

The fee is part of the operation's own transactions, never a separate send, and the review shows it. Exact to the base
unit: the fee is an integer computed from the input amount and a rate in parts per billion, rounded down, and the rest
goes to the user. It is charged once however often the operation is retried.

## Pull requests

1. **Fee function** (`transactions`, pure): `feeOf(amount, rateBillionths) -> { fee, net }` with `fee + net = amount`,
   a property test against a naive big-integer oracle, and the rate from settings (per kind, with a default of zero).
2. **Built into legs**: each kind says where the fee leaves (the input token before the swap, or the output after a
   close) and the decoder expects exactly that transfer to the fee address; a transaction with the fee missing or paid
   twice is refused by the same decode and bounds check that guards the rest.
3. **Once under retries**: the fee leg carries the operation's id and leg number as its key; a rebuilt leg for the same
   operation keeps the same fee amount from the review, so a retry or a replacement never charges again. A fork test per
   kind: the fee is on chain once, to the last base unit.
4. **Review and events**: the review shows gross, fee and net; a confirmed leg writes a `fee.charged` outbox row keyed by
   (chain, tx hash, log index), which the referral job reads.

## What it refuses

A fee off the review's amount; a fee to an address that is not the configured one; fees on while the switch is off.

## Needed

Issue #128 merged, #170's addresses, the rate per kind (the owner), and the legal clearance.
