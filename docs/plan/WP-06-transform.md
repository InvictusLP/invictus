# WP-06: Transform: prices, candles, windows and cards

- Milestone: 0.1
- Stage: transform
- Tier: standard
- Components: [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-05](WP-05-indexer-tail.md)
- Delivers: FR-001, FR-008, FR-021, FR-022, FR-121, NFR-022
- Constrained by: ADR-0097, ADR-0104, ADR-0105, ADR-0106, ADR-0108, ADR-0109, ADR-0177, ADR-0178

## Goal

Turn decoded swaps into the figures the screens show: oriented prices, USD prices from reference routes, candles valued
per swap, windows from 5 minutes to a day, and pool cards that say where each figure came from.

## Scope

In:

- `packages/data`: orientation, anchors and trust tiers, reference routes, candle and window rollups, pool cards.
- Each swap valued in USD with the quote token's price at its own place in the chain's order; `usd_coverage`.
- Recompute from raw events after a reorg (called by WP-05).

Out:

- Third-party figures (WP-07, WP-18).
- Scores (WP-19).

## Read first

- [CS-013](../design/components/CS-013-data.md), [pipeline.md](../design/pipeline.md), ADR-0104, ADR-0105, ADR-0178.
- `invictus-research/2026-10-usd-candles` and `2026-10-token-registry-and-price`.

## Steps

1. Orientation: choose each pair's quote once by anchor tier, USD hop distance, liquidity, number of active pools and
   lowest address; store it with its reason in `market.pairs`.
2. Anchors and tiers: load the stable anchors for Robinhood with their tier and issuance (ADR-0106).
3. Reference price: the liquidity-weighted median of routes of at most two hops to a trusted anchor, dropping routes
   whose thinnest pool is under $1,000 or more than 10% from the median; fresh 60 s, stale to 900 s, then unavailable.
4. Candles: fold each swap into `candles_ltf` (1 s to 30 min) and `candles_htf` (1 h to 1 d) in the same pass, with
   quote OHLC and USD OHLC of both tokens, and `usd_coverage` complete, partial or none.
5. Windows: 5m, 15m, 30m, 1h, 4h, 1d with the window before: volume, fees, TVL, fee APR, swaps, buys, net flow,
   volatility, active TVL, trend points.
6. Cards: one `pool_cards` row per pool with price, change, market cap when known, age, TVL, volume, fees, APR, plus
   `gaps` for what is missing and `sources` for each figure not read from the chain (ADR-0177).
7. Recompute candles and windows from a fork's time when WP-05 reports a reorg.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/data-orientation-anchors` | orientation, anchors, tiers |
| 2 | `feat/data-price` | reference routes and freshness |
| 3 | `feat/data-candles` | candles with USD per swap |
| 4 | `feat/data-windows-cards` | windows and cards with sources and gaps |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Prices on recorded routes stay within the thresholds or are unavailable | unit | NFR-022 |
| Candles equal a replay of the same swaps; USD columns are empty when coverage is none | unit | FR-022, ADR-0178 |
| A missing figure is unavailable with its reason, never zero | unit | FR-121, NFR-020 |
| Drift replay: stored figures within each activity bound keep p95 drift under 0.5% | replay of recorded tail | NFR-016 |
| The directory row carries its columns in order for every timeframe | unit | FR-001 |
| Every token name, symbol and logo names who declared it | unit | FR-008 |
| Headline price follows the base token in USD; pool price follows the pair | unit | FR-021 |

## Done when

- [ ] Candles and windows of a recorded day of Robinhood equal an independent replay to the unit.
- [ ] Every card field is exact, stale, unavailable with a reason, or disputed with both values.

## Risks and rollback

- A reference route through a thin pool moves the price: the $1,000 floor and the 10% band drop it.
- Rollback: recompute from raw events, kept 30 days.
