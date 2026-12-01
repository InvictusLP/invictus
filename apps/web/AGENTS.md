# web

`@invictus/web`: the INVICTUS terminal, a Next.js app exported as static shells that render on the client. It runs on
mock data until the API serves its routes: `NEXT_PUBLIC_MOCK_MODE=false` points it at the real `/v1` API, and each
route moves from mock to real once the API serves it.

## Files

| Path | What |
| --- | --- |
| `src/app/` | Routes: `(terminal)` holds the app screens; `demo`, `design` and `preview` are internal tools |
| `src/features/` | One folder per domain (pool, portfolio, rewards, shell, ...) |
| `src/components/`, `src/hooks/`, `src/providers/`, `src/lib/` | Shared UI, hooks, React providers and helpers |
| `src/api/` | The fetch and live (WebSocket) client; in mock mode it loads `mocks/browser/` |
| `mocks/` | The mock API: handlers and seeded data, a browser worker (`browser/`) and an optional HTTP server |

Browser tests (`tests/e2e/*.e2e.ts`, Playwright, a dev dependency of this app only: driving a real browser is not a few
lines of plain code) run the exported shells as the edge serves them. `shells.e2e.ts` loads each shell at 375, 768 and
1280 px and requires: status 200, no page error, no sideways scroll, and no request to any origin but its own.

## Pull request preview

The Web PR preview workflow checks the exact PR head in Chromium. Open the run's artifacts for the tested static
export and desktop and phone screenshots of the market and a pool. Failed runs retain browser traces. The artifacts
expire in seven days. Extract the archive from `apps/web` and run `pnpm preview` there to review it locally.

The mock preview uses the sample session when a reviewer selects Sign in. To test an already running mock preview,
point `WEB_PREVIEW_ORIGIN` at its origin when running `pnpm e2e`.

The shared mock preview uses the dedicated `invictus-web-preview` Worker. In Cloudflare Workers Builds, select the
repository root and `main` as the production branch, and keep automatic branch previews disabled. Set the Node and
pnpm versions to the repository pins. Use these build and deploy commands, respectively:

```sh
NEXT_PUBLIC_MOCK_MODE=true NEXT_PUBLIC_API_ORIGIN='' NEXT_TELEMETRY_DISABLED=1 RELEASE_BUILD=false pnpm --filter @invictus/web build
pnpm dlx wrangler@4.160.1 deploy --config apps/web/cloudflare/wrangler.jsonc --no-autoconfig
```

Enable Cloudflare Zero Trust and apply Access to all traffic on this Worker with an explicit reviewer allow policy.
Set the Worker runtime variables `ACCESS_TEAM_DOMAIN` to the HTTPS team URL and `ACCESS_AUD` to the Access application's
audience tag before switching from the temporary shared-token deployment. The Worker verifies the Access assertion
before looking up any file. Verify the homepage, a pool URL, and direct JavaScript with a signed-out browser and an
approved reviewer after the first Git-triggered deployment. Retire the old shared token after those checks pass.

## Commands

```sh
pnpm --filter @invictus/web dev           # http://localhost:3000, mock mode
pnpm --filter @invictus/web build         # static export to out/, with out/_shells.json
pnpm --filter @invictus/web preview       # serve out/ as the edge must, on http://localhost:3000
pnpm --filter @invictus/web check-types
pnpm --filter @invictus/web test          # Vitest: the client, and every mock answer against the contract
pnpm --filter @invictus/web e2e           # Playwright (Chromium) on out/ through the preview: build first; `playwright install chromium` once
pnpm --filter @invictus/web mock:server   # optional HTTP mock API on port 3101
# Against a real local API: NEXT_PUBLIC_MOCK_MODE=false API_DEV_ORIGIN=http://127.0.0.1:3001 pnpm --filter @invictus/web dev
# The contract suite against it:  INVICTUS_API_ORIGIN=http://127.0.0.1:3001 pnpm --filter @invictus/web test
# With a local sign-in's cookie value it also runs the signed-in reads: add INVICTUS_API_SESSION=<value> (never commit it)
```

## Rules here

- Every shape comes from `@invictus/schemas`; the web keeps no schema of its own.
- Every mock read is checked against its contract schema (`mocks/contract.test.ts`). A read still in the web's old
  shape is listed there; moving a domain to the contract removes its reads from the list, never adds one.
- A failed answer is RFC 9457 problem details (`problemSchema`), in the mock as in the API.
- The browser calls only INVICTUS's own API for data. Sign-in loads two vendor widgets, Privy's and Cloudflare Turnstile's
  (`lib/turnstile.ts`, from `challenges.cloudflare.com`, the one origin its `script-src` and `frame-src` add): they are
  UI scripts, not data calls, and the challenge's token goes to the API only.
- One static shell per screen, dynamic routes included (`/pool/`, `/token/`): the edge rewrites every path under them
  to the shell and sets each page's headers from `out/_shells.json` (`scripts/shells.mjs`), CSP hashes included. A
  page never reads its route during the build; a new inline script needs no change, a new third-party origin does.
- `security.txt` is written at build time from `SECURITY_CONTACT` and `SECURITY_EXPIRES`, which a release build
  (`RELEASE_BUILD=true`) requires (`scripts/security-txt.mjs`); no contact is invented.
- Mock code stays in `mocks/`, so removing it is one deletion once every route is real.

## Lessons learned

- None yet.
