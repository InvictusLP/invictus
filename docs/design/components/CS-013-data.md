# CS-013: data

- Path: `packages/data`
- Status: Planned, no code yet
- Satisfies: FR-001, FR-002, FR-003, FR-004, FR-005, FR-007, FR-008, FR-009, FR-010, FR-020, FR-021, FR-022, FR-026,
  FR-030, FR-060, FR-061, FR-063, FR-066, FR-067, FR-068, FR-069, FR-070, FR-071, FR-072, FR-093, FR-103, FR-105,
  FR-120, FR-123; NFR-005, NFR-020, NFR-022
- Constrained by: ADR-0091, ADR-0097, ADR-0098, ADR-0101, ADR-0103, ADR-0104, ADR-0105, ADR-0106, ADR-0108, ADR-0109,
  ADR-0146, ADR-0163, ADR-0177, ADR-0178, ADR-0180

## Responsibility

The pool and token registry, trust tiers, USD prices, candles and stats, positions' results and the ledger.

## Interface

- Registry: pools from creation events with their factory verified; tokens with their tier and issuance.
- Prices from reference routes; candles and stats; results from the ledger.

## Depends on

`core`, `db`, `chains`, `protocols`, `providers`.

## Invariants

- A pair is oriented once on the server; a price is fresh, stale or unavailable by its age.
- Canonical and bridged issuance are never summed; results split exactly into fees, price effect and costs.
