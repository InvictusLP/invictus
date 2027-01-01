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
`eth_simulateV1` (`eth-simulate.ts`, through the `SimulateRpc` the caller supplies);
`src/solana/` reads a Solana transaction's bytes down to its instructions against a registry of the programs INVICTUS
may call (`decode.ts`, and `programs.ts` for System transfer, SPL Token `transferChecked`, the compute budget, Raydium
CPMM `swapBaseInput`, Raydium CLMM `swapV2`, `increaseLiquidityV2` and `decreaseLiquidityV2`, Meteora DLMM `swap2`,
`addLiquidityByStrategy2` and `removeLiquidityByRange2`, and DAMM v2 `swap`, `addLiquidity` and `removeLiquidity`; each
swap's discriminator and account order were read from a mainnet instruction of the protocol's fixture, the liquidity
instructions' from the DLMM pinned IDL, the DAMM v2 IDL bundled in its SDK and Raydium's published CLMM IDL);
`src/index.ts` is the public API.

## Commands

```sh
pnpm --filter @invictus/transactions check-types
pnpm --filter @invictus/transactions test
```

## Rules here

- One balance (`rust/src/cash.rs`): a deposit is paid from the user's own dollars on every chain, and a plan only names
  legs from the user's wallet to the user's wallet. Money the user set aside for gas stays in their wallet, is never
  spent on a deposit and buys gas where a chain has none. INVICTUS holds no balance for a user.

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

- `solana/intent.ts` reads decoded leaves as one swap by the wallet. Beside it may sit a compute budget, the creation of
  a token account the swap uses (payer and owner the wallet), and a wrapped SOL funding (the wallet's SOL into the
  swap's input account, then a sync of it); any other instruction, a second swap, another signer, or an exact-out swap
  refuses. A zero minimum out is returned as is; the review bounds it.
- `solana/verify.ts` holds a swap to its simulation: the two token accounts must be the wallet's, of different mints,
  the input spent equal to the instruction's exact amount (an account the transaction creates starts at zero) and the
  output at least the confirmed minimum (above zero) and the instruction's own. A failed, unreadable or incomplete
  simulation refuses.
- `solana/port.ts` builds that simulation from two reads the caller wires to the chains transport (the accounts now,
  then after the run at no earlier a slot); a token account is read by owner program and length, never in part. A block
  landing between the reads skews the figures and the exact-amount check refuses it.
- `solana/review.ts` is the one call per act (a swap, a liquidity add or removal) that runs them in order (read, intent,
  simulation) and stops at the first stage that refuses; the simulation never runs on a transaction refused before it.
  An accepted review carries the sha256 of the exact bytes (`wireDigest`): what is signed must hash to it.
- `solana/liquidity.ts` does the same for one liquidity add or removal of the listed programs (a compute budget beside
  it, the wallet as signer, two different token accounts; for a Meteora DLMM add, the opening of the position it fills
  with the wallet paying and owning it, for a removal, the closing of the position it empties with the rent back to the
  wallet), and holds it to its simulation: an add may spend at most the confirmed amount and the instruction's own
  bound on each side, a removal must pay at least both (one above zero); a side moving the wrong way, or nothing
  moving, refuses.
- `solana/build.ts` builds instructions from the same layouts the decoders read (Raydium CPMM `swap_base_input`,
  Meteora DAMM v2 `swap`): the accounts, roles and data come from the vendor IDL, the pool authority is derived, and
  what is built is reviewed by the same decode, intent and simulation as any other transaction. `composeCpmmSwap` puts
  a swap, the wallet's derived token accounts, and wrapped SOL funding into one unsigned transaction; the blockhash
  and, when asked, the compute unit limit and price are the caller's (limit from the simulation, a u32).
- A Solana transaction is read like a call tree: every instruction's program and leading byte must be listed and its data
  must decode to the exact length, else the whole transaction is refused with the index. A message that reads accounts
  through an address lookup table is refused until its tables are resolved by the caller.

## Rust review

- Use `evm::verify_confirmed` and `solana::review` for authorization checks. A decoded intent alone cannot authorize a
  transaction. The caller supplies the trusted confirmation, current time and settings. A typed refusal stops the act.
- Supply each swap's confirmed quote in execution order and the slippage in parts per billion. Round the permitted
  deviation down. Exact input requires a positive output minimum at least the quote less that deviation. Exact output
  permits at most the quote plus that deviation, never an unlimited maximum, and takes no price limit: the router
  enforces the exact output only when `sqrtPriceLimitX96` is 0. The worst net changes must also satisfy the confirmed
  wallet bounds.
- Supply both confirmed minimums for every mint, increase and decrease, including a decrease in a close. At least one
  must be positive. Neither calldata minimum may fall below its confirmed side. Each deadline must lie between the
  supplied current time and the operation expiry, inclusive, in Unix seconds.
- Supply each existing position's owner and pool tokens, read at the latest block. An increase, decrease or collect on
  a position the wallet does not own is refused, as is one whose tokens are unknown.
- The EVM simulation must report `nftOutflows`, even when empty. A four-topic ERC-721 transfer out of the wallet is
  allowed only as a burn to the zero address for the manager and token ID of a confirmed close, once per close.
- Supply the whole message's base fee, the confirmed total and the settings cap in lamports. For a positive compute
  unit price require an explicit limit. Reject duplicate limits or prices. Multiply the price in micro-lamports by
  the runtime-clamped limit, round up to whole lamports and add the base fee. The review reports `feeLamports` as
  integer text. It must equal the confirmed total and stay within the cap.
- Supply the confirmed pool of every Solana act, and for a swap its input in base units and the mint it pays out. The
  encoded pool and amount must equal them, as must the mint of the account the simulation pays.
- SOL sent to a swap's input account must sum to the confirmed input and be followed by a sync of that account. With no
  such transfer the account pays from what it holds.
- Supply a Meteora DLMM add's confirmed active bin, how far it may move, its bin range and its strategy byte. Every bin
  the instruction accepts, `activeId` plus or minus `maxActiveBinSlippage`, must lie within the allowed move. The range
  and strategy must be equal, a position opened beside it must span exactly that range, and the strategy's parameter
  bytes must be zero. Any other act confirms no deposit.
- A Meteora DLMM removal is always refused as `outside-bounds`: `removeLiquidityByRange2` encodes no minimum, so
  nothing on chain would hold the confirmed one. Supporting it needs a minimum enforced in the same transaction.
- Supply the exact DAMM v2 referral account INVICTUS selected. Explicit absence requires the program's no-referral
  sentinel. A missing, substituted or unexpected referral refuses the swap.
- An event id, selector or discriminator is tested against the hash of its signature or a recorded transaction, never
  against a copy of the constant.

## Lessons learned

- None yet.
