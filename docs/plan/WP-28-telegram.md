# WP-28: Telegram app

- Milestone: 0.5
- Stage: render
- Tier: standard
- Components: [CS-005](../design/components/CS-005-telegram.md),
  [DI-004](../design/interfaces/DI-004-telegram-bot-api.md)
- Needs: [WP-27](WP-27-alerts.md)
- Delivers: FR-106
- Constrained by: ADR-0149, ADR-0183

## Goal

Run the keyless bot: commands for the linked user and deliveries pulled from the api.

## Scope

In:

- grammY bot; `GET /v1/telegram/deliveries` and `…/{id}/ack` with the service credential; `POST /v1/me/identities` to
  link.

Out:

- Mini App (1.5).

## Read first

- ADR-0149; [CS-005](../design/components/CS-005-telegram.md).

## Steps

1. Link a Telegram identity from the web app through `POST /v1/me/identities`; unlinking removes it.
2. Act for a user only with the service credential plus the linked identity, which the api checks against the link;
   the bot holds no key and no logic (ADR-0149).
3. Implement start, positions, wallet, settings, result, web, sessions, alerts and help through the user routes.
4. Pull pending deliveries from `GET /v1/telegram/deliveries` and acknowledge each after sending; a delivery stays
   pending until acknowledged.
5. Send export files as Telegram documents.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/telegram` | bot |
| 2 | `feat/api-telegram-deliveries` | routes |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A delivery reaches only its linked identity | integration | ADR-0149 |
| Each command answers for the linked user only; an unlinked user gets none | integration | FR-106 |

## Done when

- [ ] Every command answers for the linked user only.

## Security

- Threat rows on the bot acting for the wrong user and on the delivery routes.

## Risks and rollback

- Rollback: stop the bot; deliveries wait in the inbox.
