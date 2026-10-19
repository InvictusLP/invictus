# DI-001: Privy

- Status: Planned, no code yet
- Satisfies: FR-080, FR-082, FR-084, FR-085, FR-086, FR-087; NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0030, ADR-0147

## Purpose

Identity, sign-in and embedded wallets.

## Interface used

Sign-in with Google, Telegram or an external wallet; JWTs verified by the api; embedded wallets that sign in the browser
after the user's confirmation; Privy's own frames for key import and export.

## Data exchanged

Account and linked-account ids, wallet addresses. Private keys never leave Privy.

## Risks and constraints

A Privy outage stops sign-in and signing; positions and data stay readable. Facts about its import flow are confirmed in
a sandbox before use (ADR-0147).

## Replacing it

Another embedded-wallet provider with the same custody model; the wallets package is its only server-side user.
