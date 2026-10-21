# WP-32: Compliance and first run

- Milestone: 1.0
- Stage: serve, render
- Tier: complex: personal data
- Components: [CS-001](../design/components/CS-001-web.md), [CS-002](../design/components/CS-002-api.md),
  [CS-003](../design/components/CS-003-worker.md)
- Needs: [WP-23](WP-23-wallets-and-sessions.md)
- Delivers: FR-081, FR-095, FR-114, FR-125, FR-128, NFR-041, US-004, US-014
- Constrained by: ADR-0052, ADR-0068, ADR-0079, ADR-0080, ADR-0156, ADR-0168, ADR-0183

## Goal

Meet the PDP law and the GDPR, refuse sanctioned users and addresses, and guide a new user from sign-in to a funded
wallet.

## Scope

In:

- `POST /v1/me/data-requests` for exports and erasure; consents in `PATCH /v1/me`.
- Sanctions screening of addresses; edge blocking.
- Legal pages, `security.txt`, the first-run flow.

Out:

- Nothing beyond what is listed under In.

## Read first

- ADR-0079, ADR-0080, ADR-0168; US-004, US-014; [data-inventory](../security/data-inventory.md).

## Steps

1. Serve data requests: see and export, correct, withdraw analytics consent (no event after it, ADR-0052), and erasure
   after a step-up or proof of a linked identity, offering an export first; answer within the shorter period of the
   two laws, never past one month (ADR-0079).
2. Run the erasure job within 3×24 hours: in one transaction delete the account's rows, clear personal fields that
   others' rows depend on, leave a tombstone; delete the Privy user, PostHog person and Sentry events; stop indexing
   the user's wallets; re-apply the erasure list after any restore (ADR-0080).
3. Block sanctioned places at Cloudflare; screen addresses daily against OFAC's SDN list; refuse a match as a link,
   import or recipient; suspend an account holding one for a maintainer's review (ADR-0168).
4. Publish the terms (18 or older, the sanctions declaration), risk notice, privacy policy, help, and
   `/.well-known/security.txt` with `SECURITY.md` (ADR-0156).
5. Build the first run: without an invitation nothing is created (ADR-0068); with one, Turnstile, terms, wallet,
   multi-factor enrolment, risk notice, then Receive.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/worker-erasure` | data requests |
| 2 | `feat/api-sanctions` | screening |
| 3 | `feat/web-first-run` | first run and legal pages |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-014 erasure | integration | US-014 |
| US-004 first run | browser | US-004 |
| A restore re-applies the erasure list before the apps start | integration | ADR-0080 |
| A sanctioned address is refused as a recipient | unit | FR-128 |
| `/.well-known/security.txt` is served and valid | contract | FR-125 |
| A request older than the shorter legal period alerts before it is due | unit | NFR-041 |

## Done when

- [ ] US-004 and US-014 pass.

## Security

- Threat rows on sanctions and personal data.

## Risks and rollback

- Rollback: requests queue until the job is back; nothing is erased twice.
