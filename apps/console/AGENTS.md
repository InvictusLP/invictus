# console

`@invictus/console`: the maintainers' admin system and its own API: access and roles, users and support, configuration,
fees and rewards, token lists, registry, analytics, health and the audit log. A system apart from the app.

It serves on its own origin and answers only an open maintainer session on the device it was opened from
(`src/server.ts`); the session limits, the address allowlist and the rate are `system.settings` (`console.access`).

## Commands

```sh
pnpm --filter @invictus/console check-types
pnpm --filter @invictus/console test
```

## Rules here

- Maintainers are records of their own (`console.maintainers`), never user accounts; no user session reaches it, and a
  cookie, a bearer token or a forwarding header of the app opens nothing. The first maintainer comes from
  `CONSOLE_FIRST_MAINTAINER`, once.
- Sign-in is by passkey only (`src/sign-in.ts`, `@simplewebauthn/server`): the first maintainer enrols a first passkey
  with `CONSOLE_ENROLMENT_CODE` while they hold none, and a counter that does not rise is refused as a replay. Later
  maintainers come by invitation. A session lives in `console.sessions` under the hash of its cookie's
  secret, ends after its idle or absolute limit, and is bound to the device it was opened from.
- A role (viewer, operator, admin) is checked at the data layer, not only in the route. Every change needs a fresh
  passkey assertion bound to the action (made within five minutes), a reason, and an audit record (who, what, before
  and after, when; never a secret) through `audit.append`.
- The address allowlist is default-deny: an empty `ipAllowlist` refuses every address. `CONSOLE_HOST` has no default and
  names the host's tailnet address.
- A change from another origin is refused; a response is never cached or indexed; the CSP names only hashed scripts.
- Its own database role writes only its duties' tables and reads accounts only through support views. One writer per
  table: a table another process writes is read here, or changed only through its repair trigger.
- It shares the shell with the web through `ui`; neither app imports the other. It never imports `transactions` or
  `wallets` (enforced by boundaries).

## Lessons learned

- None yet.
