# DI-003: Cloudflare

- Status: Planned, no code yet
- Satisfies: FR-080, FR-128; NFR-001, NFR-033
- Constrained by: ADR-0033, ADR-0040, ADR-0046, ADR-0168

## Purpose

DNS, TLS, WAF, rate limits, Turnstile and caching of immutable public answers.

## Interface used

Proxied DNS, authenticated origin pulls, WAF and rate-limit rules, Turnstile on sign-in, cache rules by header, and
blocking by country and region for sanctioned places (ADR-0168).

## Data exchanged

Every request's IP and headers.

## Risks and constraints

A Cloudflare outage takes the product down; accepted at one-server scale.

## Replacing it

Another proxy with WAF and bot challenge; the origin accepts only the proxy's ranges.
