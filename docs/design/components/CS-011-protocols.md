# CS-011: protocols

- Path: `packages/protocols`
- Status: Planned, no code yet
- Satisfies: FR-027, FR-028, FR-041, FR-042, FR-043, FR-044, FR-045, FR-046, FR-055, FR-061, FR-062, FR-063, FR-124;
  NFR-021
- Constrained by: ADR-0016, ADR-0099, ADR-0100, ADR-0102, ADR-0118

## Responsibility

Adapters per math family, position and fee math, and the committed ABIs, IDLs and deployments of the on-chain programs.

## Interface

- Per variant: decode events, read pool state, compute a position's value, range and uncollected fees.
- The 31 deployments of ADR-0099, entered per chain and protocol after a recorded full cycle.

## Depends on

`core`, `chains`.

## Invariants

- Local values equal the contracts' within their rounding; a sampled mismatch marks the variant unverified.
- Its position and fee math has 100% branch coverage.
