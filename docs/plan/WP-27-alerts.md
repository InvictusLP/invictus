# WP-27: Alerts

- Milestone: 0.5
- Stage: transform, serve
- Tier: standard
- Components: [CS-002](../design/components/CS-002-api.md), [CS-003](../design/components/CS-003-worker.md)
- Needs: [WP-21](WP-21-position-detail.md)
- Delivers: FR-100, FR-101, FR-102, FR-103, US-011
- Constrained by: ADR-0113, ADR-0136, ADR-0149, ADR-0180, ADR-0183

## Goal

Fire alerts from tail events even when the user is offline, with controls, digests and an inbox.

## Scope

In:

- Alert routes and inbox; evaluation on each swap from the tail; deliveries in app and to Telegram.

Out:

- Telegram app itself (WP-28).

## Read first

- ADR-0136, ADR-0149; US-011; [api.md](../design/api.md) "Operations, alerts and rewards".

## Steps

1. Store rules through `/v1/me/alerts` for the kinds of FR-100 to FR-102, each with its threshold, cooldown and
   whether it also goes to Telegram (ADR-0136).
2. Evaluate position, price and pool rules in the worker on the tail's events of the pools they watch (ADR-0180), never
   on an open tab; the other kinds on their own events: a risk or tier change, an operation's outcome (ADR-0113), a
   login, a key export, a stale chain or source.
3. Apply threshold, cooldown and mute; inside quiet hours an alert goes to the inbox only.
4. Write each notification to the inbox and push it on the live inbox topic; when Telegram is on for the alert, also
   write a delivery (ADR-0149).
5. Build the periodic digest from the inbox; serve `/v1/me/inbox` and the screens, with the Alerts section of settings.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/worker-alerts` | evaluation |
| 2 | `feat/api-alerts-inbox` | routes |
| 3 | `feat/web-alerts` | screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-011 with no open tab | integration | US-011 |
| A repeat inside the cooldown is not delivered | unit | FR-103 |
| Quiet hours hold an alert for the inbox only | integration | US-011 |
| A price level and a liquidity jump each fire once | integration | FR-101 |
| A failed operation and a stale chain each fire their alert | integration | FR-102 |

## Done when

- [ ] US-011 passes.

## Risks and rollback

- Rollback: rules pause; the inbox keeps history.
