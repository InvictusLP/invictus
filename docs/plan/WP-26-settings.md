# WP-26: Settings

- Milestone: 0.4
- Stage: serve, render
- Tier: standard
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md)
- Needs: [WP-09](WP-09-session-and-wallet.md)
- Delivers: FR-092
- Constrained by: ADR-0035, ADR-0129, ADR-0183

## Goal

Give the five sections of settings through `PATCH /v1/me`, each changing the reviews it governs.

## Scope

In:

- The five sections of FR-092: Trading, Liquidity, Gas, Alerts and Network.

Out:

- Own RPC endpoint (1.1).

## Read first

- FR-092, ADR-0129; [api.md](../design/api.md).

## Steps

1. Define the settings document in `contracts` by the sections of FR-092, each field with its default and bounds,
   parsed strictly (ADR-0035); store only what differs from the defaults, through `PATCH /v1/me`.
2. Keep device preferences (theme, panel sizes) in `localStorage`; everything else is stored by the api (ADR-0129).
3. Apply Trading and Gas in each review: slippage sets the minimums, maximum swap loss and price impact limit block,
   the time limit sets the deadline, tick drift aborts, maximum gas and gas reserve bound the fee.
4. Apply Liquidity as the defaults of zaps and exits; Network sets the default chain, explorer and display currency.
5. Build the screens; the Alerts section ships with WP-27.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-settings` | document |
| 2 | `feat/web-settings` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A changed slippage changes the next review's minimum | integration | FR-092 |
| A value outside its bounds is refused with an RFC 9457 error | unit | FR-092 |
| A review over the price impact limit is blocked | integration | FR-092 |

## Done when

- [ ] Every setting is shown in the review it governs.

## Risks and rollback

- Rollback: defaults apply when absent.
