# CS-015: transactions

- Path: `packages/transactions`
- Status: Planned, no code yet
- Satisfies: FR-040, FR-041, FR-042, FR-043, FR-044, FR-045, FR-046, FR-047, FR-048, FR-049, FR-050, FR-051, FR-052,
  FR-053, FR-054, FR-055, FR-089, FR-090, FR-091, FR-118; NFR-023, NFR-024, NFR-031
- Constrained by: ADR-0110, ADR-0111, ADR-0112, ADR-0113, ADR-0114, ADR-0115, ADR-0117, ADR-0118, ADR-0142, ADR-0167,
  ADR-0176, ADR-0179

## Responsibility

Builds, decodes, validates and simulates transactions; keeps nonces, estimates fees, sends privately where possible and
keeps each operation idempotent.

## Interface

- Builders per action; the buy-and-sell simulation; the review a user confirms.
- Nonce per chain and address; fan-out of signed bytes, privately where possible and on Robinhood to its sequencer
  (ADR-0179); status by the chain's signals.

## Depends on

`core`, `chains`, `protocols`, `providers`. The only place protocol SDKs run.

## Invariants

- Nothing is signed that was not decoded, validated and simulated from fresh state.
- A retry never sends a second transaction for one user action; fees equal the confirmed review.
