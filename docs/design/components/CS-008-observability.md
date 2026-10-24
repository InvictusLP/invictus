# CS-008: observability

- Path: `packages/observability`
- Status: Planned, no code yet
- Satisfies: FR-122; NFR-010, NFR-011, NFR-070
- Constrained by: ADR-0074, ADR-0075, ADR-0090

## Responsibility

pino logs, OpenTelemetry traces and metrics, and the count of every upstream call.

## Interface

- A logger and tracer per process, with the correlation id carried through requests, jobs and traces.
- Counters of upstream calls by chain, provider, method and path.

## Depends on

`core`; Grafana Cloud and Sentry (DI-008).

## Invariants

- Secrets are redacted before export; metric labels never carry user, wallet or pool ids.
