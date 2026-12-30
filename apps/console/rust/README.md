# Maintainer console reads

Set `CONSOLE_HOST` to the console's own tailnet IP and `CONSOLE_ORIGIN` to its HTTPS origin. The listener uses
`CONSOLE_PORT` (8090 by default). Without a host only the separate loopback health listener starts. Set its port
with `INVICTUS_CONSOLE_HEALTH_PORT` or the existing `INVICTUS_CONSOLE_PROBE_PORT`. Keep the pinned database CA,
host and address configuration and use the `console` database role. Only the session activity timestamp changes.

The console checks the socket address directly. It ignores forwarding headers. An absent, invalid or empty allowlist
denies all addresses. Refreshes read the five console settings on demand after 30 seconds. The only POST is the
same-origin setting preview. Both audit reads need an operator. The other pages need a viewer.

The shipped database grants do not yet allow the console to read the sanctions list. Both sanctions routes return
503 until a migration grants the console SELECT on `vm`, `address`, `list_entry`, `listed_on` and `refreshed_at` in
`compliance.sanctioned_addresses`. Never treat unavailable data as clearance.

## Compare both servers

From the repository root with Docker running, run this command.

```sh
pnpm --filter @invictus/console run test:parity
```

The test uses the migrated test database and the console role for both servers. The Rust example listens on loopback.
For timed answers the test checks the reported instant against the request clock and gives that instant to the
TypeScript handler. It compares status, non-transport headers and parsed JSON without printing bodies.
The test verifies refusal before applying the proposed sanctions grant only to the disposable database. It checks
three corrections against the data itself. Malformed addresses cannot be padded or truncated into a different
account. Listing dates preserve the calendar day stored by Postgres. A millisecond cursor must not skip another row
in that millisecond.

## Remaining work before replacing TypeScript

Enrolment, sign-in and step-up need an approved WebAuthn implementation. Validate the challenge, origin, relying
party and user verification. Consume each challenge once. Refuse a sign counter that does not advance atomically.

- Enrol the first passkey only for a listed maintainer without one. Check the configured enrolment code or a valid
  invitation, require a resident credential, save the credential and consume invitations.
- Sign in with a discoverable passkey. Open an audited, device-bound session using a random 32-byte token. Store
  its hash and set the secure, HTTP-only, strict same-site console cookie. Sign-out must end the session and clear it.
- Bind step-up to the maintainer, session and action. Audit verification and issue a single-use grant for five
  minutes. Consume it from `x-step-up` before the matching action.

The TypeScript server records a `console_access` security event for each refused address, origin and session, and for
each failed session check. This server answers those refusals but does not record them yet. Add the events before the
switch.

Each change needs the correct origin, a fresh grant, strict input validation, a reason and a role check in the
transaction that appends the audit entry. Never log codes, credentials, personal data or exported contents.

| Change | Minimum role and other requirements |
| --- | --- |
| Invite, change role or remove a maintainer | Admin. Keep a last admin and end removed maintainers' sessions. |
| Create or revoke a user invitation | Operator. Reveal a new code once and store its hash. |
| Add or revoke an access rule | Admin. Validate the subject and effect. |
| Change or roll back a setting | Admin. Validate the schema and expected revision. Append history. |
| Set a flag or stop all flags | Operator. Require a recorded cycle to enable an action. |
| Set an explorer | Admin. Validate the chain and URL templates. |
| Create, publish or withdraw an announcement | Operator. Validate slides and publication state. |
| Create or end a banner | Operator. Critical creation needs admin. Validate the time window. |
| Review a hook | Operator to block, admin to allow. Record findings. |
| Decide a suspension | Operator to uphold, admin to lift. Require an open case. |
| Change trader status | Operator to pause or delist, admin to list. Check the transition. |
| Change the verified token list | Admin to add an existing token, operator to remove an active entry. |
| Export audit rows | Operator. Bound the time and rows, escape CSV formulas and audit the count. |
