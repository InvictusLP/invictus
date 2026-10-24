# WP-22: Portfolio

- Milestone: 0.3
- Stage: serve, render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-003](../design/components/CS-003-worker.md)
- Needs: [WP-20](WP-20-wallet-history.md)
- Delivers: FR-064, FR-065, FR-067, FR-068, FR-069, FR-093, US-009
- Constrained by: ADR-0072, ADR-0146, ADR-0164, ADR-0183

## Goal

Give the portfolio its summary, daily results, performance by token, pair and pool, display currency, the activity log
and CSV exports.

## Scope

In:

- `GET /v1/me/portfolio`, `/daily`, `GET /v1/operations`, `GET` and `POST /v1/me/data-requests` for CSV within 100,000
  rows and five a day.
- Exchange rates hourly from CoinGecko (ADR-0164).

Out:

- Tax formats (1.3).

## Read first

- ADR-0072, ADR-0146, ADR-0164; [api.md](../design/api.md).

## Steps

1. Serve totals summed when any part changes, at most once a second.
2. Serve daily rows and net worth.
3. Group performance in the browser from closed positions.
4. Run CSV exports as data requests with files and expiry.
5. Show values in the chosen currency with the rate's time.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-portfolio` | routes |
| 2 | `feat/worker-exports` | CSV jobs |
| 3 | `feat/web-portfolio` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| CSV equals the screens' figures | integration | FR-065 |
| US-009 on the portfolio pages | browser | US-009 |
| The activity log lists every action with status, hash and cost | integration | FR-064 |
| Values convert to the display currency with the rate's source and age | unit | FR-093 |

## Done when

- [ ] US-009 passes; an export file expires as configured.

## Risks and rollback

- Rollback: exports are jobs; disable the kind.
