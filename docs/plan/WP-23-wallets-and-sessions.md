# WP-23: Wallets, sessions and step-up

- Milestone: 0.3
- Stage: serve, render
- Tier: complex: step-up guards money and keys
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-016](../design/components/CS-016-wallets.md)
- Needs: [WP-09](WP-09-session-and-wallet.md)
- Delivers: FR-066, FR-083, FR-084, FR-088, US-004, US-007
- Constrained by: ADR-0029, ADR-0098, ADR-0106, ADR-0165

## Goal

Show balances canonical and bridged apart, Receive with arrivals, manage sessions, and require a step-up before
sensitive actions.

## Scope

In:

- Balances by Multicall on open and Transfer events while online.
- `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{id}`.
- Step-up: one-time challenge, Privy multi-factor, the embedded wallet's signature (ADR-0165).

Out:

- Sends and transfers (WP-25).

## Read first

- ADR-0165; US-004, US-007.

## Steps

1. Read balances with one Multicall per wallet on open, then follow Transfer events while online; canonical and bridged
   holdings are shown apart and never summed, `suspect` tokens are left out of totals (ADR-0106).
2. Show Receive with the address in its chain's format, its QR code and arrivals pushed on the balances topic.
3. Record each session's last activity; list devices, revoke one, log out and end all; end a session idle for seven
   days (ADR-0029).
4. Offer multi-factor enrolment by passkey or authenticator app, never SMS; ask after the first wallet is created and
   require it before the first sensitive action.
5. Issue a step-up challenge bound to the action and its parameters for 60 seconds; accept it only when the signature
   is valid, the address is an embedded wallet of the account, Privy shows an enrolled method and the challenge is
   unused (ADR-0165).
6. Check Privy's verification window and refresh lifetime in a sandbox (G-09) and write the values into ADR-0165.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/api-balances` | balances |
| 2 | `feat/api-sessions` | sessions |
| 3 | `feat/api-step-up` | step-up |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| A reused or expired challenge is refused | unit | ADR-0165 |
| US-004 and US-007 | browser | US-004, US-007 |
| Canonical and bridged USDC of one wallet are never summed | unit | FR-066 |
| A challenge signed for another action or other parameters is refused | unit | FR-084 |
| Revoking a session ends it on its next request; end all ends every one | integration | FR-083 |

## Done when

- [ ] US-004 and US-007 pass.

## Security

- Trust boundary: browser to api; threat row "A stolen session moves funds or exports a key".

## Risks and rollback

- Rollback: step-up failing closed blocks sensitive actions, never allows them.
