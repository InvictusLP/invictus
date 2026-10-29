# web

`@invictus/web`: the INVICTUS terminal, a Next.js app exported as static shells that render on the client. It
came from the `invictus-web` repository on 2026-10-28 and is still fed by mock data: `NEXT_PUBLIC_MOCK_MODE=false`
points it at the real `/v1` API, which does not exist yet. Each route moves from mock to real once the API serves it.

## Files

| Path | What |
| --- | --- |
| `src/app/` | Routes: `(terminal)` holds the app screens; `demo`, `design` and `preview` are internal tools |
| `src/features/` | One folder per domain (pool, portfolio, rewards, shell, ...) |
| `src/components/`, `src/hooks/`, `src/providers/`, `src/lib/` | Shared UI, hooks, React providers and helpers |
| `src/api/` | The fetch and live (SSE) client; in mock mode it loads `mocks/browser/` |
| `src/internal/schemas`, `src/internal/core` | The web's own schemas and domain helpers, until it uses `@invictus/contracts` and `@invictus/core` |
| `mocks/` | The mock API: handlers and seeded data, a browser worker (`browser/`) and an optional HTTP server |

## Commands

```sh
pnpm --filter @invictus/web dev           # http://localhost:3000, mock mode
pnpm --filter @invictus/web build         # static export to out/, with out/_shells.json
pnpm --filter @invictus/web preview       # serve out/ as the edge must, on http://localhost:3000
pnpm --filter @invictus/web check-types
pnpm --filter @invictus/web test          # Vitest: the client, and every mock answer against the contract
pnpm --filter @invictus/web mock:server   # optional HTTP mock API on port 3101
```

## Rules here

- `src/internal/` is temporary: new code imports `@invictus/contracts`, never `@/internal/schemas`.
- Every mock read is checked against its contract schema (`mocks/contract.test.ts`). A read still in the web's old
  shape is listed there; moving a domain to the contract removes its reads from the list, never adds one.
- A failed answer is RFC 9457 problem details (`problemSchema`), in the mock as in the API.
- The browser calls only INVICTUS's own API (ADR-0123); `src/lib/fx.ts` breaks this until it moves to the server.
- One static shell per screen, dynamic routes included (`/pool/`, `/token/`): the edge rewrites every path under them
  to the shell and sets each page's headers from `out/_shells.json` (`scripts/shells.mjs`), CSP hashes included. A
  page never reads its route during the build; a new inline script needs no change, a new third-party origin does.
- Mock code stays in `mocks/`, so removing it is one deletion once every route is real.

## Lessons learned

- None yet.
