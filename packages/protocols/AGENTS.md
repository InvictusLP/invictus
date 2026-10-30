# protocols

`@invictus/protocols`: per-protocol ABIs and IDLs, deployments, strict decoders and pool math per family (product,
tick, singleton, bin). Pure: no I/O.

Layout: `src/families/<family>/` holds the shared math of a family (`tick`, `singleton`); `tests/` holds the naive exact
oracles the property tests compare against. Unit tests sit beside their source; shared helpers are exported as
`@invictus/protocols/tests` and imported only from tests. Imports: `core` and `chains` only, plus `viem` for keccak and
ABI encoding.

## Commands

```sh
pnpm --filter @invictus/protocols check-types
pnpm --filter @invictus/protocols test
```

## Rules here

- One folder per protocol, one file per variant (`uniswap/v3.ts`); a deployment changes only through review, and each
  ABI or IDL records its source and fetch date.
- Decoding is strict by topic and ABI; an unknown version returns a decode error with its reason, never a guess.
- Math is exact `bigint` with the protocol's own rounding, property-tested against a `bigint` oracle. `number` never
  holds an amount or a price; a tick, a fee and a decimals count are the only integers it holds.
- Pool math is a port of the protocol's own code (tick math, sqrt price math), never a re-derivation from formulas; a
  price leaves this package as an exact `Ratio`.
- A v3 `Swap` event carries the pool's balance change; the singleton pool manager's carries the swapper's. Read both
  through `swapFlow` and `singletonSwapFlow`.

## Lessons learned

- None yet.
