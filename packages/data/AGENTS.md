# data

`@invictus/data`: the pure domain: pool and token registry, orientation, prices and routes, USD valuation, candles,
windows, activity, live keys and their Lua scripts, search.

Today: `live` (revision padding, set-if-newer and due-queue Lua scripts, attention, publish after commit), `windows`
(rolling sums and distinct traders kept on time by a timing wheel), `activity` (decayed swap rates, class, field-group
modes, wait bounds), `candles` (buckets, the commutative fold, USD sides, derived intervals, coverage ranges, provider
bars), `registry` (pool registration, token rows, trust tiers, holdings), `orient` (pair orientation), `price`
(weighted median, token prices and anchor peg, provider reconciliation), `value` (swap and figure USD values),
`text` (search text, flags, length caps) and `rewards` (referral shares from fee events, exact and replay-safe). Each
folder exports through `src/index.ts`; unit tests sit beside their source.

## Commands

```sh
pnpm --filter @invictus/data check-types
pnpm --filter @invictus/data test    # the live tests start their own Redis through Testcontainers; Docker must run
```

The Rust crate (`rust/`, `invictus-data`) prices every token of a chain in two layers, so many planted pools cost one
route each. Test it with `cargo test -p invictus-data`.

## Rules here

- No clock, network or process state: time and I/O come in as parameters, so live, backfill and replay agree. The
  boundaries check lets `src` import only `core`, `schemas`, `protocols` and `zod`, and a test refuses clock, random,
  environment and network globals.
- Thresholds are parameters; their defaults live in `system.settings` and reach here through the caller.
- Prices and USD values are `Ratio` with a named rounding, amounts are `bigint`; no `Number` for money.
- A pool is registered only from a verified creation event; identical tokens and self-pairs are refused.
- Orientation is decided once, with its reason; a flip is recorded.
- The candle fold is commutative (open by lowest revision, close by highest); short intervals derive exactly from the
  base interval.
- Reference prices use a liquidity-weighted median with a minimum liquidity and an outlier rule; USD is valued swap by
  swap at the quote's price at its place in the order.
- Redis writes are compare-and-set by revision through set-if-newer scripts.

## Lessons learned

- None yet.
