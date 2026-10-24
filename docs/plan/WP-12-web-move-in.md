# WP-12: Web move-in

- Milestone: 0.1
- Stage: render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-018](../design/components/CS-018-ui.md)
- Needs: [WP-08](WP-08-reads-and-live.md), [WP-09](WP-09-session-and-wallet.md), [WP-10](WP-10-operations.md),
  [WP-11](WP-11-positions.md)
- Delivers: FR-001, FR-020, FR-021, FR-022, FR-023, FR-024, FR-029, FR-121, FR-123, FR-127, NFR-002, NFR-003, NFR-043,
  NFR-050, NFR-051, NFR-052, NFR-053, NFR-054, US-003, US-005
- Constrained by: ADR-0120 to ADR-0141, ADR-0183

## Goal

Bring invictus-web into `apps/web` with its history and point it at the real api, so that Discover, the Workstation,
Positions and the operation tray work on the slice.

## Scope

In:

- The move of ADR-0121, one pull request per step, the app working after each.
- Calls moved to the routes of ADR-0183 through the oRPC client and TanStack Query; the live client on the WebSocket;
  errors as RFC 9457 problems mapped to plain messages.
- The web fixes recorded in the status: no 1w timeframe; swaps without trader identity; `BIN_POSITION_LIMIT` 70 by
  default and 1,400 at most; `customRpc` removed until FR-094.

Out:

- Screens of later milestones; they stay on the mock runtime.

## Read first

- [CS-001](../design/components/CS-001-web.md), ADR-0121, ADR-0127, ADR-0128, ADR-0134, [api.md](../design/api.md)
  "Calls per screen" and the migration table.

## Steps

1. Move the repository with its history into `apps/web`; adopt this repository's tooling (pnpm, Biome, markdownlint,
   hooks).
2. Merge its `core` and `schemas` into `core` and `contracts`; replace the endpoint registry and `fetch` with the oRPC
   client.
3. Point the live client's `LiveTransport` at the WebSocket; remove server-sent events.
4. Fold search and facets into the pool list, stats into the pool, quotes into `/v1/quotes`, the network panel into
   `/v1/chains`, replay into the position and its pool's candles.
5. Map errors by problem type; an unknown type shows a generic message with its reference id.
6. Remove Vercel Analytics and Speed Insights; keep the mock runtime for local work and browser tests.
7. Apply the four web fixes above.
8. Run Playwright with axe at phone, tablet and desktop widths on the mock runtime, and the slice flows against a local
   api.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `chore/web-move-in` | history, tooling |
| 2 | `refactor/web-contracts` | `core` and `contracts`, oRPC client |
| 3 | `refactor/web-live` | WebSocket transport |
| 4 | `refactor/web-routes` | calls on the routes of ADR-0183, problem errors |
| 5 | `fix/web-adr-conformance` | the four web fixes |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Discover, Workstation and Positions at three widths with axe | browser | NFR-050, NFR-051 |
| A swap updates the price and forming candle within a second of the api receiving it | browser against the slice | US-003 |
| Zap in: the review shows every field; one confirmation signs all | browser against a fork | US-005 |
| Each route's first-load JavaScript within its budget | CI | NFR-003 |
| The directory renders FR-001's columns and timeframes | browser | FR-001 |
| The invert toggle persists per user | browser | FR-020 |
| Every value renders its state: stale with age, unavailable with reason, disputed with both | component | FR-121 |
| Explorer links appear only for checked patterns | unit | FR-123 |
| The menu is Discover, Positions, Portfolio, Rewards | browser | FR-127 |
| LCP, INP and CLS within NFR-002 in Playwright | browser | NFR-002 |
| No analytics event before consent; none carries personal data | browser | NFR-043 |
| Suites pass on Chromium, Firefox and WebKit | browser | NFR-052 |
| Every screen's loading, signed-out, empty, failed and partial states render without layout shift | component, browser | NFR-053 |
| No user-facing string outside English | review | NFR-054 |

## Done when

- [ ] The slice flows pass against a local api on a Robinhood fork; screenshots committed.
- [ ] No call to an RPC endpoint or a third party leaves the browser (ADR-0123).

## Risks and rollback

- Rollback: each step is its own pull request; the mock runtime keeps the app usable.
