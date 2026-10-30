# wallets

`@invictus/wallets`: the wallet vendor's server side. The root entry verifies tokens and step-ups and lists wallets
for the api; the `./signer` entry holds the authorization credential and its signing calls.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/wallets check-types
pnpm --filter @invictus/wallets test
```

## Rules here

- Only the worker job that advances operations imports `./signer`, in the worker's `signer` role; the api never does
  (enforced by boundaries).
- It never stores a user's private key, seed or key share, and never signs for a user outside the policy the user
  approved: chain, allowed contracts and methods, the user's own recipients, no transfer out, caps per transaction and
  per day.
- Vendor tokens are verified with ES256 only, keys by `kid`, and `iss`, `aud`, `exp` and `nbf` checked.

## Lessons learned

- None yet.
