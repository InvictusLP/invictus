# core

`@invictus/core`: exact numbers and identifiers every other workspace builds on: token amounts as `bigint` with their
decimals, base units on the wire, ratios with a named rounding, and the lexical identities of chains, pools and tokens.

## Commands

```sh
pnpm --filter @invictus/core check-types
pnpm --filter @invictus/core test
```

## Rules here

- `core` imports nothing from the workspace and has no runtime dependency; `pnpm run boundaries` enforces the first.
- No floating point: amounts are `bigint` atoms with decimals, ratios are `bigint` fractions, and every division names
  its rounding.
- A token amount on the wire is its base units (`toUnits`, `fromUnits`): an integer string that fits a uint256, read
  beside the token's decimals.
- An identity here is lexical only; that a contract or account is the right one is proven on chain.
- Only a deterministic, I/O-free primitive used across owners belongs here, and it lands with its test. A business
  rule stays with its owner.

## Lessons learned

- None yet.
