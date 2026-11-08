# wallets

`@invictus/wallets`: the wallet vendor's server side. The root entry verifies tokens and step-ups and lists wallets
for the api; the `./signer` entry holds the authorization credential and its signing calls.

The root entry verifies vendor access tokens and the signature of a step-up (EIP-191 for EVM, Ed25519 for Solana, a
key's own signature only); wallet lists follow.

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
