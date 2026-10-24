# WP-16: Discover complete

- Milestone: 0.2
- Stage: serve, render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-14](WP-14-evm-chains.md)
- Delivers: FR-002, FR-003, FR-004, FR-005, FR-006, FR-009, FR-010, US-001, US-002
- Constrained by: ADR-0036, ADR-0101, ADR-0108, ADR-0129, ADR-0131, ADR-0180, ADR-0183

## Goal

Make Discover the full directory: tabs, filters and screener metrics, all chains, tags, facets, search with pasted
links, the watchlist and the token page.

## Scope

In:

- `GET /v1/pools` with every parameter of [api.md](../design/api.md) and `include=facets`.
- Search by name, symbol, address and pasted links from a fixed list of hosts; the server never fetches a link; stale
  results queued for refresh (ADR-0180).
- `GET /v1/tokens/{chain}/{address}`.
- `PATCH /v1/me` watchlist; URL state for filters (ADR-0129).
- Launchpad and RWA tags (ADR-0108).

Out:

- Trending order before G-13 closes (WP-19): the tab shows Top until then.

## Read first

- [api.md](../design/api.md), [data-flow.md](../design/data-flow.md) "A refresh, by activity", ADR-0108, ADR-0129;
  US-001 and US-002.

## Steps

1. Add the filters to the list query with indexes for each sort column; `pg_trgm` for text search.
2. Write `directory_counts` per chain and tab every minute; serve facets from it.
3. Parse pasted links against the fixed host list into a pool or token reference; refuse other hosts.
4. Queue stale search results once per pool for the refresher; push refreshed figures.
5. Build the token page from `tokens`, `risks` and the token's pools.
6. Wire the web screens: tabs, filters, all-chains view, tags with launchpad logos, watchlist.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-pools-filters` | filters, sorts, facets |
| 2 | `feat/api-search` | search and links |
| 3 | `feat/api-tokens` | token page route |
| 4 | `feat/web-discover` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-001: timeframe, sorts, unavailable TVL, shared URL | browser | US-001 |
| US-002: pasted links resolve; other hosts refused; token page lists every pool | browser | US-002 |
| A search never makes the server fetch a pasted URL | unit | ADR-0036 |
| The watchlist persists and lists its pools | browser | FR-006 |
| Launchpad and RWA tags show the launchpad's logo | component | FR-009 |

## Done when

- [ ] US-001 and US-002 pass on all chains of 0.2.

## Risks and rollback

- Search load forcing refreshes: single flight per pool and limits per IP.
- Rollback: filters are additive; the list keeps working without them.
