# CS-017: admin

- Path: `apps/admin`
- Status: Planned, no code yet
- Satisfies: FR-110, FR-115; NFR-032
- Constrained by: ADR-0037, ADR-0040, ADR-0044, ADR-0081, ADR-0106, ADR-0118, ADR-0142, ADR-0144, ADR-0168, ADR-0173,
  ADR-0174

## Responsibility

The only place maintainer work happens: the admin API and its screens, reached only over the tailnet.

## Interface

- Access gate: invitations, the allowlist, bans, and later open registration.
- Fee settings and exemptions, claims, token lists, action flags, suspensions for sanctions review.
- A support view of one account; the OpenAPI document and Swagger UI in production.

## Depends on

`contracts`, `core`, `ui`, `config`, `observability`, `db`, `data`; Postgres through PgBouncer; Tailscale's local API.

## Invariants

- Listens only on the tailnet; no route from Cloudflare or Caddy reaches it.
- A maintainer signs in with a tailnet identity read from Tailscale's local API and a passkey; every write and every
  support view needs a passkey assertion bound to the action, made within five minutes, and writes the audit log.
- Its database role `admin` writes only its own tables and reads accounts through support views; it never imports
  `wallets` or `transactions`.
