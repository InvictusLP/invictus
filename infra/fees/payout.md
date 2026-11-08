# Fee address and weekly payout float

Fees are paid to one fee address per chain family, and reward claims are paid from a separate payout wallet that holds
one week of expected claims. The two stay apart: the configuration refuses a payout wallet equal to the fee address.
Fees stay off for a family whose fee address is not set (`FEE_ADDRESS_EVM`, `FEE_ADDRESS_SOLANA`;
`PAYOUT_ADDRESS_SOLANA` for the payout wallet), which is the state until the owner sets them.

## Weekly move

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:69584b11760ac5a9197bc7f1d79c7d38051163d5f30ccce68a8e63e724e3fd7f -->

1. Read the coming week's claims to pay from the reward queue in the console and the payout wallet's existing unspent
   reward-token balance. Calculate both in the token's integer base units.
2. Move only the shortfall, `max(0, queued claims - unspent balance)`, of the reward token from the fee address to the
   payout wallet, with the one signature of the fee address's owner. If the unspent balance exceeds the queued claims,
   transfer that excess from the payout wallet to the secure treasury wallet under the payout wallet's signing policy,
   leaving only the amount needed for the queue.
3. After the transfers confirm, check the payout wallet's balance against the current queue before the week's claims
   are paid. Proceed only when the balance equals the queued reward-token amount; otherwise reconcile the shortfall or
   excess and repeat the check.

<!-- /coderabbit-ai-generated:v1 -->

## Sweep

Move what the fee address holds beyond the coming week's claims to the treasury, signed by the same owner.

## If the payout key leaks

1. Stop paying claims in the console.
2. Move the payout wallet's balance to a fresh wallet and set its address as `PAYOUT_ADDRESS_SOLANA`.
3. Restart the processes that read it. The loss is at most one week's float, since the payout wallet holds no more and
   its policy allows only transfers of the reward token under a daily cap.
4. Record the cause in the incident note before resuming.
