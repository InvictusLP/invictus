# core

Exact numbers and identifiers every other package builds on: token amounts as `bigint` with their decimals, base
units on the wire, ratios with a named rounding, and the lexical identities of chains, pools and tokens. Brought over
from `invictus-web/packages/core` with only what the contract needs.

## Commands

```sh
pnpm --filter @invictus/core check-types
pnpm --filter @invictus/core test
```

## Rules here

- `core` imports nothing from the workspace (ADR-0174); `pnpm run boundaries` enforces it.
- No floating point: amounts are `bigint` atoms with decimals, ratios are `bigint` fractions, and every division names
  its rounding (ADR-0024).
- A token amount on the wire is its base units (`toUnits`, `fromUnits`): an integer string that fits a uint256, read
  beside the token's decimals.
- An identity here is lexical only; that a contract or account is the right one is proven on chain.
- No runtime dependency. A function lands here with its test.

## Lessons learned

- None yet.
