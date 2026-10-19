# core

The vocabulary every other part shares: token units, exact fixed-point math, CAIP-2 chains, addresses, pool identity and
the states a value can be in. Spec: [CS-006](../../docs/design/components/CS-006-core.md).

## Commands

```sh
pnpm --filter @invictus/core test
pnpm --filter @invictus/core check-types
```

## Boundaries

- Imports no `@invictus/*` package (ADR-0170). npm libraries are allowed when small, audited and free of dependencies
  of their own, since the web app bundles this package (ADR-0139): today only `@scure/base`.
- Imported by every app and package.
- Pure functions only: no I/O, no clock reads, no global state. Time comes in as an argument (`aged(observed, now, …)`).

## Rules here

- 100% of lines, statements, functions and branches (ADR-0016); every rule that holds for all inputs has a fast-check
  property, every refusal a test.
- Amounts are `bigint` in smallest units; nothing here rounds without saying which way (`mulDiv(…, 'up')`), and a
  decimal string with more digits than a token has is an error, not a rounding (ADR-0024).
- A missing value is `unavailable` with its reason, never `0n` (ADR-0024).
- Addresses are parsed once at the edge into their branded types; EVM addresses are lowercase.

## Lessons learned

- None yet.
