# providers

`@invictus/providers`: third-party adapters (market, security, routing, FX, sanctions, images), the field
catalogue, allocation, budgets, and the guarded fetch.

Layout: `src/http/` (`guarded-fetch.ts`, `ip-ranges.ts`); `src/adapters/` (one file per provider: request, strict
schema, mapping to a `Reading`, and the cost of the call; `call.ts` is the shared JSON call);
`src/security/read.ts` cuts an answer to the fields the provider owns on the chain and shapes the `asset.risks`
row; `tests/fixtures/` holds provider answers as recorded; `tests/fakes/hostile-server.ts` is the local server the
guarded-fetch tests connect to.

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
- RugCheck (`adapters/rugcheck.ts`, Solana only) is built and off (`DISABLED_BY_DEFAULT`) until a person has read its
  terms. It reads only what a recorded answer showed: a risk it names that is one of our checks (never `none`: a list that
  does not name a check proves nothing about it) and a locked share above zero (0 is also its answer for a token with no
  known liquidity).
- Codex (`adapters/codex.ts`) is one GraphQL POST whose key travels only in the `Authorization` header; its cost is the
  `usageData` the query asks for. Its bars are priced in the pool's own orientation, never inferred from a price: the
  answer names the pool's two tokens, matched to the registry's token0 and token1 (asked again for the other token
  when the order is reversed, refused when the addresses are not the pool's). A bar with a null price is listed as
  unpriced, never written as zero.
  Its traders are unique buyers and unique sellers counted apart, so no unique-trader total comes from it.
- Trust Wallet (`adapters/trust-wallet.ts`) reads one `info.json` from its public assets repository on the chains it
  covers (Ethereum, BNB Chain, Base, Solana). An EVM token is named there by its checksummed address, so the address
  is checksummed first. The file is served as plain text, so the call accepts that type. Only https links are kept;
  a token not listed (404) is `unavailable`, not an error to retry.
- Images are decoded with a pixel cap off the main thread and re-encoded. Keys never reach a log or an error.

## Lessons learned

- None yet.
