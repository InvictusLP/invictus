# providers

`@invictus/providers`: third-party adapters (market, security, routing, FX, sanctions, images), the field
catalogue, allocation, budgets, and the guarded fetch.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/providers check-types
pnpm --filter @invictus/providers test
```

## Rules here

- Every URL INVICTUS does not control goes through the guarded fetch: `https` and listed IPFS gateways only, DNS
  pinned, address ranges checked on every hop, at most 3 redirects, size, type and a 10 s limit.
- One provider per chain per datum, set in allocation; a datum is never fetched from two.
- Each metered provider has a daily share and a month cap; past 90% of the month only security calls go on.
- Every catalogue field has an owner or a stated reason on every chain, checked by a test.
- Answers are parsed by strict schemas and become `Observed` values or `Unavailable` with a reason.
- Images are decoded with a pixel cap off the main thread and re-encoded. Keys never reach a log or an error.

## Lessons learned

- None yet.
