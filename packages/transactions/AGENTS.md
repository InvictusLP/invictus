# transactions

`@invictus/transactions`: building, simulating, nonces, fees, private sending and idempotency of operations; the only
place protocol SDKs run.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/transactions check-types
pnpm --filter @invictus/transactions test
```

## Rules here

- Every transaction is decoded in full (chain, assets, amounts, recipients, allowances), simulated from its exact
  bytes, and its balance changes checked; a payload that cannot be decoded is refused.
- Amounts, minimums and slippage bounds come from a fresh simulation at the latest block right before sending, never
  from displayed values. Approvals are for the exact amount.
- A confirmation binds the simulated amounts; a changed simulation needs a new confirmation.
- An operation kind ships only with its decoder and its balance-change check.
- It signs nothing; the user's wallet or the policy-bound signer does.

## Lessons learned

- None yet.
