# WP-18: Status panel and providers

- Milestone: 0.2
- Stage: extract, serve
- Tier: standard
- Components: [CS-002](../design/components/CS-002-api.md), [CS-014](../design/components/CS-014-providers.md),
  [DI-005](../design/interfaces/DI-005-market-data.md), [DI-006](../design/interfaces/DI-006-security.md)
- Needs: [WP-14](WP-14-evm-chains.md)
- Delivers: FR-122
- Constrained by: ADR-0036, ADR-0058, ADR-0078, ADR-0107, ADR-0110, ADR-0177

## Goal

Show every chain's health and gas in USD, and fill the figures only providers have, under a paid plan chosen from
measured volume.

## Scope

In:

- `/v1/chains` for every chain.
- The market-data plan decided by the owner (G-14) and its attribution.
- Provider clients with primary and fallback, timeouts, breakers and bulkheads; values with source and time in
  `sources`.
- GoPlus verdicts beside our own simulation (DI-006).

Out:

- Prices from providers: they are only a dispute check (ADR-0177).

## Read first

- [DI-005](../design/interfaces/DI-005-market-data.md), ADR-0107, ADR-0177; the cost section of the architecture page
  (about 372,000 CoinGecko credits a month).

## Steps

1. Measure a week of provider calls by tier; the owner chooses the plan (G-14); record it in ADR-0107's successor if it
   changes the decision.
2. Write the clients in `packages/providers` through the guarded fetch.
3. Fill market cap, FDV and supply by attention tier; store each with source and observation time.
4. Compare our price with DexScreener and GeckoTerminal; mark disputed beyond 0.5%.
5. Set budget alerts for each paid provider.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/providers-market-data` | clients and attribution |
| 2 | `feat/worker-provider-fill` | fill by tier, disputes |
| 3 | `feat/api-chains-all` | status panel |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A provider outage serves the last value with its state | unit | ADR-0058 |
| A price beyond 0.5% shows disputed with both values | unit | FR-121, ADR-0177 |
| The status panel shows head lag, source health and gas in USD per chain | browser | FR-122 |

## Done when

- [ ] Provider figures show their source and age on every screen; budget alerts configured.

## Risks and rollback

- Terms not answered (G-08): a provider without an answer is not used.
- Rollback: provider fields fall back to unavailable.
