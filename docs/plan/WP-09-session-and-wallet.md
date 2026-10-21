# WP-09: Session and wallet

- Milestone: 0.1
- Stage: serve
- Tier: complex: it authenticates users and creates their wallets
- Components: [CS-002](../design/components/CS-002-api.md), [CS-016](../design/components/CS-016-wallets.md),
  [DI-001](../design/interfaces/DI-001-privy.md), [DI-003](../design/interfaces/DI-003-cloudflare.md)
- Needs: [WP-01](WP-01-foundations.md), [WP-02](WP-02-database.md)
- Delivers: FR-080, FR-085, NFR-030, NFR-032
- Constrained by: ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0033, ADR-0034, ADR-0037, ADR-0068, ADR-0168, ADR-0183

## Goal

Let an invited user sign in with Google or Telegram through Privy behind Turnstile, hold a session the api verifies on
every request, and get one embedded wallet.

## Scope

In:

- `POST /v1/session`, `DELETE /v1/session`, `GET /v1/me` and `PATCH /v1/me` (settings and pair inversion only),
  `GET /v1/me/wallets`, `POST /v1/me/wallets` (create one embedded EVM wallet).
- `packages/wallets` with the Privy server SDK: token verification, wallet creation, linked accounts.
- The allowlist of maintainers and invitations at sign-in (ADR-0068); sanctions at the edge (ADR-0168).

Out:

- External-wallet sign-in and several wallets (WP-25).
- Step-up (WP-23).
- Sessions list (WP-23).

## Read first

- [CS-016](../design/components/CS-016-wallets.md), [DI-001](../design/interfaces/DI-001-privy.md), ADR-0027, ADR-0029,
  ADR-0037; the threat model section "Browser → api".

## Steps

1. Verify Privy access tokens on every request: signature against published keys, issuer, audience, expiry with at most
   30 s of leeway; tokens only in HttpOnly cookies on INVICTUS's domain.
2. On `POST /v1/session`, check Turnstile, the invitation or allowlist, and create or load the principal and identity;
   answer one generic message on any refusal.
3. Record each session's last activity and end it after seven idle days.
4. Run every query of a signed-in request through `withPrincipal` (WP-02).
5. Create an embedded EVM wallet through Privy on `POST /v1/me/wallets` and store it in `account.wallets`.
6. Audit sign-ins and wallet creation (ADR-0081).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/wallets-privy` | Privy SDK wrapper, token verification |
| 2 | `feat/api-session` | session routes, invitation check, idle expiry |
| 3 | `feat/api-me-wallets` | `/v1/me`, wallet creation |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A forged, expired or wrong-audience token is refused | unit | NFR-032 |
| A user without invitation gets the generic refusal and nothing is created | integration | US-004 |
| One principal never reads another's wallets through the api | integration | ADR-0037 |
| No key material is ever stored or logged | review of every path | NFR-030 |

## Done when

- [ ] 100% of branches in the api's authentication and authorization and in `wallets` (ADR-0016).
- [ ] A sign-in on a sandbox Privy app creates one principal and one wallet, visible only to that session.

## Security

- Trust boundary: browser to api. Threat model rows on stolen or forged sessions, sanctioned users and cross-site
  requests apply; the plan maps each to its control.

## Risks and rollback

- Privy facts not yet checked in a sandbox (G-09): the refresh lifetime is verified before production.
- Rollback: sessions revoke on deploy if the verification changes.
