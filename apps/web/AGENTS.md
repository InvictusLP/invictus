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
pnpm --filter @invictus/web build         # static export to out/
pnpm --filter @invictus/web preview       # serve out/ on http://localhost:3000
pnpm --filter @invictus/web check-types
pnpm --filter @invictus/web mock:server   # optional HTTP mock API on port 3101
```

## Rules here

- `src/internal/` is temporary: new code imports `@invictus/contracts`, never `@/internal/schemas`.
- The browser calls only INVICTUS's own API (ADR-0123); `src/lib/fx.ts` breaks this until it moves to the server.
- Mock code stays in `mocks/`, so removing it is one deletion once every route is real.

## Lessons learned

- None yet.
