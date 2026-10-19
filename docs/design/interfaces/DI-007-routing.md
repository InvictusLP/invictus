# DI-007: Routing and bridging

- Status: Planned, no code yet
- Satisfies: FR-047, FR-091; NFR-031
- Constrained by: ADR-0107, ADR-0112, ADR-0142

## Purpose

Swap routes inside deposits and exits, and bridges between chains.

## Interface used

LI.FI on a commercial plan; Across.

## Data exchanged

The user's address in each request, as LI.FI requires; amounts and tokens.

## Risks and constraints

Routes are decoded, validated and simulated like any transaction; a route's fee is shown in the review.

## Replacing it

Another aggregator behind the same builder interface in `transactions`.
