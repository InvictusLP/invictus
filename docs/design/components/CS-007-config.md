# CS-007: config

- Path: `packages/config`
- Status: Planned, no code yet
- Satisfies: FR-094; NFR-035, NFR-082
- Constrained by: ADR-0038, ADR-0042, ADR-0065, ADR-0072

## Responsibility

Reads the environment once at start and parses it with zod; a process with a missing or malformed setting does not
start.

## Interface

- One typed configuration object per role.

## Depends on

`core`.

## Invariants

- Secrets come from the environment file written by the deploy; none are in the repository or the image.
