# DI-008: Telemetry and alerting

- Status: Planned, no code yet
- Satisfies: FR-122; NFR-010, NFR-011, NFR-064
- Constrained by: ADR-0074, ADR-0075, ADR-0155

## Purpose

Traces, metrics, logs, errors, external checks and alerts.

## Interface used

Grafana Cloud (OTLP), Sentry, Healthchecks.io; alerts to Telegram.

## Data exchanged

No personal data: secrets redacted, no user, wallet or pool ids in labels.

## Risks and constraints

Free tiers bound retention; what must last is in Postgres.

## Replacing it

Any OTLP backend.
