# DI-001: Privy

- Status: Planned, no code yet
- Satisfies: FR-054, FR-080, FR-082, FR-084, FR-085, FR-086, FR-087; NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0165, ADR-0166, ADR-0167, ADR-0168

## Purpose

Identity, sign-in and embedded wallets.

## Interface used

Sign-in with Google, Telegram or an external wallet; JWTs verified by the api; embedded wallets that sign in the browser
after the user's confirmation; key export on Privy's origin; key import through `importWallet` on an isolated page
(ADR-0166); multi-factor by passkey or authenticator app, verified within Privy's window (ADR-0165); signers bound by
policies, for automation only (ADR-0167).

## Data exchanged

Account and linked-account ids, wallet addresses, policies. An imported key passes through the import page's memory to
Privy and nowhere else; otherwise private keys never leave Privy.

## Risks and constraints

A Privy outage stops sign-in and signing with embedded wallets. Privy's terms make INVICTUS responsible for clear notice
and consent for signers, and its acceptable use policy excludes sanctioned places and persons (ADR-0168). Still
confirmed in a sandbox: whether the refresh lifetime slides, the shortest multi-factor window, import per family.

## Replacing it

Another embedded-wallet provider with the same custody model; the wallets package is its only server-side user.
