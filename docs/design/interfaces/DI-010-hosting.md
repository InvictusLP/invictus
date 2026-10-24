# DI-010: Hosting and backups

- Status: Planned, no code yet
- Satisfies: FR-095; NFR-012, NFR-014
- Constrained by: ADR-0062, ADR-0063, ADR-0073

## Purpose

The server, its infrastructure and off-provider backups.

## Interface used

A DigitalOcean Droplet in SGP1 behind its firewall, managed by OpenTofu; Backblaze B2 for pgBackRest.

## Data exchanged

All stored data; backups encrypted with keys held elsewhere.

## Risks and constraints

A provider outage is recovered from B2 within the RPO and RTO.

## Replacing it

Any host that runs Docker; backups already live at another provider.
