# console

`@invictus/console`: the maintainers' screens and their API: the access gate, fees and claims, token lists, flags,
suspensions and a support view. Reachable only on the private network.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/console check-types
pnpm --filter @invictus/console test
```

## Rules here

- No route exists to it from the internet; identity comes from the private network's local API, never from a request
  header, and a passkey is checked as well.
- Every write and every support view of an account needs a passkey assertion bound to that action and made within
  five minutes, and lands in the audit log. A session ends after eight hours, or one hour idle.
- Maintainers are records, not user accounts; one is added only by another, with a passkey.
- Its own database role writes only its duties' tables and reads accounts only through support views.
- It shares the shell with the web through `ui`; neither app imports the other. It never imports `transactions` or
  `wallets` (enforced by boundaries).

## Lessons learned

- None yet.
