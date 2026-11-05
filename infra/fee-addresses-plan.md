# Fee addresses and the weekly payout float: plan

Draft for approval, no code. It moves money. Most of this issue is done by the owner, outside the repository; the
repository change is small.

## The owner's part (cannot be done by an agent)

- A Safe 1-of-1 on EVM whose address is mined through `saltNonce`, so the address is the same on all six EVM chains, owned
  by the owner's hardware wallet. Its Solana counterpart: a vanity keypair kept offline with USDC, USDT and wrapped SOL
  token accounts created before launch.
- A payout wallet that holds one week of expected claims, with a policy: transfers of the reward token only, a daily cap.
- The weekly move of the coming week's claims from the fee address to the payout wallet (one signature).

## The repository's part (one pull request, ~150 lines)

- Config that names the fee address per chain family and the payout wallet's address, read from the environment by
  `config` and validated at start: an EVM address with a checksum, a Solana account of 32 bytes. Nothing is a default;
  a missing address keeps fees off, which is the state until legal clearance.
- A deploy-workflow check that fails when the addresses of two environments are equal, and when a production address is
  the zero address.
- A runbook in `infra/`: the weekly move, the sweep, and what to do when the payout key leaks (it loses at most one
  week's float).

## What it refuses

Starting with fees on and no fee address; the same address in two environments; the payout wallet equal to the fee
address (the two jobs stay apart).

## Needed

The mined Safe address, the Solana fee account, the payout wallet address and its policy id, and the legal clearance that
switches fees on. I will not generate or guess any of them.
