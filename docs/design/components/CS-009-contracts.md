# CS-009: contracts

- Path: `packages/contracts`
- Status: Planned, no code yet
- Satisfies: FR-097, FR-116, FR-121; NFR-020, NFR-082
- Constrained by: ADR-0044, ADR-0045, ADR-0049, ADR-0083, ADR-0158, ADR-0183

## Responsibility

The schemas of everything that crosses a process: procedures, live topics, events and job payloads.

## Interface

- oRPC contract per procedure: route, input, output, errors; the routes of ADR-0183 ([api.md](../api.md)).
- Live topic schemas: snapshot, revision, delta.
- Job descriptions: queue, payload, id derivation.

## Depends on

`core`; zod.

## Invariants

- Amounts and prices are decimal strings in smallest units; values carry their state; errors are typed.
