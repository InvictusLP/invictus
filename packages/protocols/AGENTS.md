# protocols

`@invictus/protocols`: per-protocol ABIs and IDLs, deployments, strict decoders and pool math per family (product,
tick, singleton, bin). Pure: no I/O.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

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
  holds an amount or a price.

## Lessons learned

- None yet.
