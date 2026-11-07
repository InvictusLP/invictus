# transactions

`@invictus/transactions`: building, simulating, nonces, fees, private sending and idempotency of operations; the only
place protocol SDKs run.

Layout: `src/decode/` decodes the calls of a transaction down to their leaves against a registry of the contracts INVICTUS
may call (`registry.ts`, `tree.ts`, `multicall.ts`); `src/index.ts` is the public API.

## Commands

```sh
pnpm --filter @invictus/transactions check-types
pnpm --filter @invictus/transactions test
```

## Rules here

- A call tree is decoded to the end or refused whole: an unknown target, an unlisted function, calldata that does not
  decode, a wrapper sent with native value, or a tree past its depth or size limit refuses the
  transaction, and the refusal names where.

- Every transaction is decoded in full (chain, assets, amounts, recipients, allowances), simulated from its exact
  bytes, and its balance changes checked; a payload that cannot be decoded is refused.
- Amounts, minimums and slippage bounds come from a fresh simulation at the latest block right before sending, never
  from displayed values. Approvals are for the exact amount.
- A confirmation binds the simulated amounts; a changed simulation needs a new confirmation.
- An operation kind ships only with its decoder and its balance-change check.
- It signs nothing; the user's wallet or the policy-bound signer does.

## Lessons learned

- None yet.
