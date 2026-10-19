# CS-005: telegram

- Path: `apps/telegram`
- Status: Planned, no code yet
- Satisfies: FR-100, FR-101, FR-102, FR-103, FR-106, FR-107; NFR-030
- Constrained by: ADR-0136, ADR-0149

## Responsibility

A keyless client of the api for Telegram: commands, and deliveries pulled from the api.

## Interface

- Commands: start, positions, wallet, settings, result, web, sessions, alerts and help.
- Fetches pending deliveries from one api procedure and acknowledges each.

## Depends on

`contracts`, `core`, `config`, `observability`; the Telegram Bot API (DI-004).

## Invariants

- Holds no keys and has no database or queue access.
- Acts for a user only with its service credential plus the user's linked Telegram identity, checked by the api.
