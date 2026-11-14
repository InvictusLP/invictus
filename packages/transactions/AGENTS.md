# transactions

`@invictus/transactions`: building, simulating, nonces, fees, private sending and idempotency of operations; the only
place protocol SDKs run.

Layout: `src/decode/` decodes the calls of a transaction down to their leaves against a registry of the contracts
INVICTUS may call (`registry.ts`, `tree.ts`, `multicall.ts`, `erc20.ts`, and `position-manager.ts`, the entry of a
Uniswap v3 style position manager, and `swap-router.ts`, that of a v3 style swap router); `src/intent/` reads decoded
leaves back as the acts they make (`position.ts`, `swap.ts`);
`src/fee/` splits an amount into the platform fee and the rest (`split.ts`, rounded down, exact);
`src/simulate/` holds the bounds a review confirms (`bounds.ts`: out at most, in at least, nothing else out) and the
check of a simulation against them (`verify.ts`, through a `SimulationPort` the caller supplies), and the port over
`eth_simulateV1` (`eth-simulate.ts`, through the `SimulateRpc` the caller supplies); `src/index.ts` is the
public API.

## Commands

```sh
pnpm --filter @invictus/transactions check-types
pnpm --filter @invictus/transactions test
```

## Rules here

- A simulation that reverts, cannot be read, or leaves the confirmed bounds (more of an asset out, less in, or an asset
  out that the bounds do not name) is refused. Slippage is parts per billion and rounds against the wallet.

- The `eth_simulateV1` port runs the exact calls as the wallet on the latest block, with native transfers traced and no
  gas charged, and reads the wallet's changes from the transfer logs the calls emitted; the answer is parsed once by a
  strict schema and one that does not fit throws (unreadable). A token that moves balances without a log is not seen.

- A call tree is decoded to the end or refused whole: an unknown target, an unlisted function, calldata that does not
  decode, a wrapper sent with native value, or a tree past its depth or size limit refuses the
  transaction, and the refusal names where.

- A position manager pays only the wallet: a `mint` or `collect` to any other address, the zero address included, is
  refused, as is native value on a call that has no use for it. An approval is accepted only as the exact amount a
  `create` or `add` right after it asks for, of a token of the position's pool, to that manager; one left over, looser
  or for another token is refused. A call is read only by the role of the contract it is at: a token approves, a
  manager makes position calls.
- A swap router pays only the wallet. Only the single-pool `exactInputSingle` and `exactOutputSingle` of the v3
  periphery router (the shape with a `deadline`) are decoded; the router02 shape and multi-hop paths are refused as
  unknown. Each swap is preceded by exactly one approval of its input token to its router, for the most it may spend
  (the amount of an exact-in swap, the maximum of an exact-out one); an approval left over, looser, tighter or for
  another token or spender is refused, and so is native value. The balance-change bounds of swaps are the worst the
  calls allow (`swapBounds`): at most the input maximum out, at least the output minimum in, netted per token.
- Every transaction is decoded in full (chain, assets, amounts, recipients, allowances), simulated from its exact
  bytes, and its balance changes checked; a payload that cannot be decoded is refused.
- Amounts, minimums and slippage bounds come from a fresh simulation at the latest block right before sending, never
  from displayed values. Approvals are for the exact amount.
- A confirmation binds the simulated amounts; a changed simulation needs a new confirmation.
- An operation kind ships only with its decoder and its balance-change check.
- It signs nothing; the user's wallet or the policy-bound signer does.

## Lessons learned

- None yet.
