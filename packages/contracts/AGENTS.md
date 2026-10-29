# contracts

The contract between the web and the API (`@invictus/contracts`): zod shapes of every request and response, the
operation registry (`src/registry.ts`) and the OpenAPI 3.1 document generated from it (`openapi.json`). Taken
from `invictus-web` (`contracts/registry.ts`, `packages/schemas`) and changed by the 2026-10-26 integration review;
`WEB-CHANGES.md` lists what the web must change to consume it.

## Commands

```sh
pnpm --filter @invictus/contracts check-types
pnpm --filter @invictus/contracts test
pnpm --filter @invictus/contracts generate        # rewrite openapi.json from the registry
pnpm --filter @invictus/contracts check:openapi   # fail when the committed openapi.json differs (CI)
```

## Rules here

- `contracts` imports only `@invictus/core` (ADR-0174).
- A value is `exact`, `stale`, `provisional`, `disputed` or `unavailable` through `measured()` (ADR-0024, ADR-0185).
  `unavailable` carries a reason and never a number; `disputed` carries both values with their sources. A USD figure
  that can be unvalued is `usd` (measured), never a bare `decimal`.
- A token amount is `units`: base units as an integer string, beside a `TokenRef` (or the pool's `base` and `quote`)
  that carries `decimals`. Prices, USD and percents are `decimal` text. No binary floats for money.
- Errors are RFC 9457 problem details with `code` and, when it applies, `retryAfterSeconds`.
- An operation exists only through `src/registry.ts`, with a request and a response schema that are named in
  `components`. Change a schema or an operation, then run `generate` and commit `openapi.json` with it; never edit
  `openapi.json` by hand.
- `src/internal/` holds the contracts between indexer, worker and api (outbox events, jobs, Redis keys, due queue,
  candle rows). It is the separate entry `@invictus/contracts/internal`, not part of `openapi.json`; every object is
  strict, and key builders take the env as a parameter.
- Mock-only operations are not part of this contract.

## Lessons learned

- None yet.
