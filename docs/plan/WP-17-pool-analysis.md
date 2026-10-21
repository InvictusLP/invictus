# WP-17: Pool analysis

- Milestone: 0.2
- Stage: serve, render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-003](../design/components/CS-003-worker.md)
- Needs: [WP-14](WP-14-evm-chains.md)
- Delivers: FR-025, FR-026, FR-027, US-003
- Constrained by: ADR-0097, ADR-0103, ADR-0183

## Goal

Give the Workstation its recent swaps with distinct traders, the daily series, analytics and range estimates over the
series INVICTUS keeps.

## Scope

In:

- `…/swaps` without trader identity; distinct traders as a bounded range (receipts on per-block chains, GeckoTerminal on
  range-polled ones).
- `…/history` from `pool_days` and `candles_htf`.
- Analytics and range estimate computed in the browser from `/history` and `/candles`, labelled as estimates.
- Pool history on open: last day, then up to seven days in the background (P5).

Out:

- Fee backtests (not built, ADR-0097).

## Read first

- ADR-0097, ADR-0103; US-003; [pipeline.md](../design/pipeline.md) rows "Workstation".

## Steps

1. Serve `…/swaps` by cursor from the raw events of the last thirty days; no row carries a trader (ADR-0103).
2. Count distinct traders per window from receipts on Ethereum, Base and HyperEVM and from GeckoTerminal on Robinhood,
   BSC and Arc, shown as a range between the larger of buyers and sellers and their sum; on Solana the count is
   `unavailable` until ADR-0103 names a source; GeckoTerminal serves buyers and sellers for 60 of 60 sampled Solana
   pools (`invictus-research/2026-10-etl-e2e`), the candidate ADR-0103 names when this package is built.
3. Serve `…/history` from `pool_days` and `candles_htf`; reads never aggregate raw events (ADR-0097).
4. Compute fee APR, volume to TVL, fees over time, realized volatility and liquidity concentration in the web app from
   `/history`, `/candles` and the depth, labelled with the date the series starts.
5. Compute the range estimate (share of past time in range, value against holding) over the same series, labelled as
   an estimate from past data; no fee forecast.
6. On open, load the pool's last day, then fill up to seven days in the background (P5); older history is not fetched.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-swaps-history` | routes |
| 2 | `feat/worker-pool-history` | P5 job |
| 3 | `feat/web-analysis` | analytics, range estimate |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-003: estimate labelled, no fee forecast; halted chain shows its time | browser | US-003 |
| No swap row carries a trader | contract | FR-025 |
| A Solana pool shows the distinct-trader count as unavailable, never zero | unit | FR-025 |

## Done when

- [ ] US-003 passes on every chain.

## Risks and rollback

- Rollback: routes are additive; the screens hide the tabs without them.
