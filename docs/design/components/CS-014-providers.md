# CS-014: providers

- Path: `packages/providers`
- Status: Planned, no code yet
- Satisfies: FR-001, FR-008, FR-009, FR-047, FR-048, FR-091; NFR-013, NFR-070
- Constrained by: ADR-0036, ADR-0058, ADR-0107, ADR-0109, ADR-0110, ADR-0177

## Responsibility

Clients of third-party services: market data, token facts, security, routing and bridging.

## Interface

- One client per provider, each behind a primary and a fallback, with source and freshness on its values.
- Provider figures fill only what the chain lacks; a price from a provider is a dispute check (ADR-0177). The paid
  plan is chosen before launch (G-14).

## Depends on

`core`, `config`, `observability`; DI-005 to DI-007; the guarded fetch.

## Invariants

- Every call has a timeout, bounded retries, a breaker and its own bulkhead.
- A provider is used only within its terms.
