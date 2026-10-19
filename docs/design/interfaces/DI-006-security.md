# DI-006: Token security

- Status: Planned, no code yet
- Satisfies: FR-048; NFR-031
- Constrained by: ADR-0107, ADR-0110

## Purpose

Honeypot and token risk signals.

## Interface used

GoPlus token security, used beside INVICTUS's own buy-and-sell simulation.

## Data exchanged

Token addresses; no user data.

## Risks and constraints

A missing answer never allows a trade: the simulation decides, and unknown or suspect tokens are blocked.

## Replacing it

Another security feed; the simulation remains the gate.
