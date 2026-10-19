# DI-004: Telegram Bot API

- Status: Planned, no code yet
- Satisfies: FR-106, FR-107; NFR-030
- Constrained by: ADR-0136, ADR-0149

## Purpose

The channel of the telegram app.

## Interface used

Bot updates and messages through grammY.

## Data exchanged

Telegram user and chat ids; alert texts.

## Risks and constraints

Telegram's limits on message rate; the bot token is a secret with an owner.

## Replacing it

Deliveries stay in the api; another channel would be another keyless client.
