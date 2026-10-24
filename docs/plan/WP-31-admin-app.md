# WP-31: Admin app

- Milestone: 1.0
- Stage: serve, render
- Tier: complex: maintainer actions
- Components: [CS-017](../design/components/CS-017-admin.md)
- Needs: [WP-30](WP-30-fees-and-rewards.md)
- Delivers: FR-110, FR-115, US-015
- Constrained by: ADR-0068, ADR-0081, ADR-0118, ADR-0144, ADR-0165, ADR-0173

## Goal

Give maintainers the gate, fees, exemptions, claims, token lists, hook reviews and settings, on the tailnet only, each
action with a passkey and an audit entry.

## Scope

In:

- `apps/admin` with its own `/admin/v1` routes and screens from `packages/ui`.
- `system.settings` changes (activity bounds, ranking weights).

Out:

- Nothing beyond what is listed under In.

## Read first

- ADR-0173; [CS-017](../design/components/CS-017-admin.md); US-015.

## Steps

1. Create `packages/ui` by moving shared components out of web.
2. Serve `apps/admin` on the tailnet only; sign in with the Tailscale identity read from the local API, then a passkey;
   a session ends after eight hours, or one hour idle.
3. Keep maintainers as their own records: the first created by the `migrate` role from configuration, the others added
   or removed by a maintainer.
4. Require, for every write and every support view, a passkey assertion bound to that action within five minutes, and
   write it to the audit log (ADR-0081).
5. Build the duties: the gate (invitations, allowlist, bans; ADR-0068), fees and exemptions, claims, token lists,
   action flags (ADR-0118), suspensions, `system.settings` and the support view of one account.
6. Give the app its own `admin` database role that writes only those tables; a claim is marked paid only after a worker
   job proves on chain that the transaction pays the claimed amount.
7. Serve the OpenAPI document and Swagger UI here in production (ADR-0044).

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/ui-package` | shared components |
| 2 | `feat/admin` | routes and screens |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| US-015 | integration | US-015 |
| The admin app is unreachable off the tailnet | drill | ADR-0173 |

## Done when

- [ ] US-015 passes.

## Security

- Threat section "Maintainers".

## Risks and rollback

- Rollback: previous digest.
