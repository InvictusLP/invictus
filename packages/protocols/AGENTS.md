# protocols

`@invictus/protocols`: per-protocol ABIs and IDLs, deployments, strict decoders and pool math per family (product,
tick, singleton, bin). Pure: no I/O.

Layout: `src/families/<family>/` holds the shared math of a family (`tick`, `singleton`, `product`); `src/<protocol>/`
holds one protocol (`abi/`, `deployments.ts`, one file per variant); `src/decode/` holds the strict decoders; `tests/`
holds the naive exact oracles and `tests/fixtures/` the recorded logs the tests compare against. Unit tests sit beside
their source; shared helpers are exported as `@invictus/protocols/tests` and imported only from tests. Imports: `core`
and `chains` only, plus `viem` for keccak, ABI encoding and event decoding, `@scure/base` for base58 accounts and `zod`
for the log shape.

## Commands

```sh
pnpm --filter @invictus/protocols check-types
pnpm --filter @invictus/protocols test
```

## Rules here

- One folder per protocol, one file per variant (`uniswap/v3.ts`); a deployment changes only through review, and each
  ABI or IDL records its source and fetch date.
- Decoding is strict by topic and ABI: a log that is unknown to the ABI, malformed, or not the canonical encoding of
  what it decodes to returns a `DecodeError` with its reason, never a guess and never a partial object.
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:6b3f76f9e1dd91b593d9a981373e0d94d8a984bf366272f65b5075150793a757 -->

- An ABI is copied from a verified source (Sourcify first, then Etherscan v2) and never written by hand; its
  `abi/sources.json` entry records the source URL, match, verification date and fetch date. Nothing is fetched at
  runtime. Exception: Etherscan v2's [getsourcecode response](https://docs.etherscan.io/api-reference/endpoint/getsourcecode)
  has no verification date field. If the explorer also provides no verification date, record `verifiedAt: null`
  with `verificationDateUnavailableReason` and preserve `fetchedOn`; never substitute the fetch or creation date.
  Record an unsuccessful Sourcify lookup with its URL, check date and returned match status. For Ramses
  `v2-pair.json` on HyperEVM, the 2026-11-08 lookup returned HTTP 404 with null match, creationMatch and runtimeMatch;
  [HyperEVMScan](https://hyperevmscan.io/address/0x4378d5838193fdc3ed256f6c9d37dcde2c3a60cd#code)
  displayed no verification date.

<!-- /coderabbit-ai-generated:v1 -->

- Recorded logs in `tests/fixtures` carry the arguments they must decode to, from a stored row or read by hand from the
  words of the log, never from the decoder under test.
- Math is exact `bigint` with the protocol's own rounding, property-tested against a `bigint` oracle. `number` never
  holds an amount or a price; a tick, a fee and a decimals count are the only integers it holds.
- Pool math is a port of the protocol's own code (tick math, sqrt price math), never a re-derivation from formulas; a
  price leaves this package as an exact `Ratio`.
- A v2 pair's `Sync` is the truth of its reserves; `product/swap.ts` has the pair contract's `getAmountOut` and
  `getAmountIn` with the fee in parts per billion, checked against real swaps to the wei.
- An ABI event with an unnamed parameter (v2's `PairCreated`) gets the key `unnamed<position>`; the checks are the same.
- PancakeSwap v3 shares the tick family's math and its factory event with Uniswap v3, but its pool has its own ABI: `Swap`
  also carries the protocol fees set aside, and `slot0` holds `feeProtocol` as a `uint32`. Decode a pool with its own
  protocol's ABI, never another's.
- Aerodrome v2 pools are Solidly pools: `product/solidly.ts` ports the pool's `getAmountOut` (fee in whole basis points
  off the input, stable curve by Newton's method on 18-decimal scaled reserves), checked against real Base swaps to the
  wei. The factory sets each pool's fee, so a quote needs the fee read for that pool.
- Aerodrome Slipstream shares the tick family's math, but its pool is named by tick spacing and `PoolCreated` has no fee:
  read the fee from the pool, where a fee module may change it.
- Ramses v3 has its own pool ABI (`Mint` carries a position `index`, `PoolCreated` the fee as a topic and the tick
  spacing in its data); its HyperEVM factory has the Robinhood factory's runtime code but for the metadata hash, so one
  verified ABI serves both. A pool's fee can be adjusted: read it from the pool.
- Ramses v2 pairs are Solidly pairs with their own math (`product/ramses.ts`): the fee is `fee()` in parts per million,
  `_get_y` stops once a step moves by one, and `getAmountOut` pays one unit under the curve (a swap that takes the curve's
  last unit is one above the quote). Its factory is verified nowhere; it emits Uniswap v2's `PairCreated` (same topic),
  so it is read through that ABI, and real logs of it decode to their words. Quote only with the pair's own `fee()`.
- Ramses DLMM is a Liquidity Book pool: amounts travel as packed words, token X in the low 128 bits (`unpackAmounts`).
  The bin math is not ported yet; the variant decodes events only.
- PancakeSwap Infinity pools are keyed by six fields (`currency0`, `currency1`, `hooks`, `poolManager`, `fee`,
  `parameters`), not Uniswap v4's five, and a pool's hook callbacks are bits 0..15 of `parameters`, not bits of the
  hook's address. `parse.initialize` checks the id against the key with the manager that emitted the event, so a
  pool read from the wrong manager or with a forged key throws. A pool with a hook is read only when `reviewHook` is
  given that hook among the reviewed ones; the caller owns that list.
- An Infinity Bin pool keeps its bin step in bits 16..31 of `parameters` (the tick spacing's place in a CL pool, which
  takes bits 16..39), and its `Mint` and `Burn` carry one packed word per bin: the first amount (currency0) in the low 128
  bits, the second above. Read it with `unpackAmounts`; the bin price math is not here yet.
- A Solana swap event (`meteora/dlmm/swap-event.ts`, `meteora/damm/swap-event.ts`, `raydium/cpmm/swap-event.ts`,
  `raydium/clmm/swap-event.ts`) is decoded from the event's bytes: the discriminator and the exact length are checked
  first and a flag byte other than 0 or 1 is refused, as `unknown-event` or `malformed-data`. A DLMM `Swap2Evt` and a
  DAMM v2 `EvtSwap2` are inner-instruction events the program's logs do not show; a Raydium `SwapEvent` (CPMM, CLMM) is
  a log, so read only the logs the program itself wrote (another program may log an event of that name). A DLMM
  `hostFee` is taken out of the protocol's share.
- A v3 `Swap` event carries the pool's balance change; the singleton pool manager's carries the swapper's. Read both
  through `swapFlow` and `singletonSwapFlow`.
- Metric (`metric/omm.ts`) is an oracle-priced pool, so the tick and product math here do not apply: a price provider
  gives the price. Its factory is one address, registered where Metric is live (Ethereum, BSC, Robinhood); Base and
  HyperEVM have the same code but Metric is not live there. Only the factory's `PoolCreated` and the ABIs are decoded
  so far; the pool's packed `Swap` and bin events come with their layout read from the verified source.
- Solana accounts are decoded by owner, discriminator and exact length (`meteora/dlmm/pool.ts`), never read in part;
  `meteora/dlmm/price.ts` is a port of the program's `pow` (Q64.64, truncating) and fails where the program does.
  Fixtures of real accounts hold values read by hand from their bytes with the IDL's offsets.
- `meteora/dlmm/quote.ts` ports the client's `quote_exact_in` for the pool's own liquidity (per-bin volatility fee,
  fee on input or output, rounding as the program). It stops, never assumes: an unloaded bin array, a resting limit
  order on the path, a pool with token transfer fees or a disabled pool is a failure with a reason, not a number.
- `meteora/damm/pool.ts` decodes a DAMM v2 `Pool` (1,112 bytes) by owner, discriminator and length. The base fee is
  read as its scheduler fields; a volatility fee or a compounding pool is flagged, so a quote can refuse what it does
  not model.
- `meteora/damm/swap.ts` quotes an exact-in swap of a concentrated-liquidity pool (fee on the output, or on the input
  when the pool collects in token B and B is paid in). A scheduled or dynamic fee, a compounding pool or a Token-2022
  mint is `unsupported`. The vaults pay the referral fee on top of the trader's amount when the swap names a referral
  account.
- `meteora/dlmm/capabilities.ts` holds what a DLMM position can hold (`hardMaxBins`, 1,400); `checkBinRange` stops a
  range past it.
- `raydium/cpmm/swap.ts` ports the program's `swap_base_input` (trade and creator fee, on input or output by the pool's
  mode) over the vault balances less the fees the pool holds. A mint on another token program than the classic one is
  `unsupported` (transfer fees are not modelled); a quote that cannot be given is a reason, never a number.
- `raydium/clmm/tick-math.ts` ports the program's `get_sqrt_price_at_tick` and `get_tick_at_sqrt_price` (Q64.64, the
  program's own multipliers, truncating); it is not the Q96 tick family's math and shares none of its constants.

## Lessons learned

- None yet.
