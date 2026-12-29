# Web first visits

A signed-out Discover visit used **433536 B of JavaScript**, down 23.4% from 566104 B.

## Browser measurements

The baseline was 14a0ed23. Both runs used a production static export with the mock bundle off, the same local
preview and a frozen local mock API behind a loopback proxy. Each row used a new Chromium context at 390 by 844 CSS
pixels, device scale 2, touch, 4x CPU slowdown, 80 ms latency, 8 Mbit/s down and 2 Mbit/s up. These are lab
measurements on a shared laptop.

JS and CSS are external response bodies in bytes from Resource Timing, Brotli quality 4. Requests include HTML,
assets and API calls before interaction. The pool shell opens the first pool in the mock list. The release dialog
counts towards the first visit. Measurements end one second after network idle. The CI check counts only modern
scripts and script preloads in each HTML shell, so asynchronous work can make browser totals higher.

| Route | JS before | JS after | CSS before | CSS after | Requests before | Requests after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| / | 566104 | 433536 | 22973 | 23060 | 64 | 56 |
| /404.html | 424085 | 374313 | 22973 | 23060 | 38 | 36 |
| /404/ | 424085 | 374313 | 22973 | 23060 | 38 | 36 |
| /_not-found/ | 424085 | 374313 | 22973 | 23060 | 38 | 36 |
| /alerts/ | 562285 | 396083 | 22973 | 23060 | 51 | 41 |
| /demo/ | 424085 | 374313 | 22973 | 23060 | 38 | 36 |
| /design/ | 463280 | 378999 | 22973 | 23060 | 39 | 32 |
| /legal/risk/ | 424085 | 374189 | 22973 | 23060 | 32 | 29 |
| /legal/terms/ | 424085 | 374189 | 22973 | 23060 | 32 | 29 |
| /pool/ | 706062 | 583981 | 22973 | 23060 | 65 | 61 |
| /portfolio/ | 598421 | 454608 | 22973 | 23060 | 53 | 45 |
| /positions/ | 623892 | 438788 | 22973 | 23060 | 53 | 45 |
| /preview/ | 434267 | 384773 | 22973 | 23060 | 34 | 32 |
| /privacy/ | 424085 | 374189 | 22973 | 23060 | 32 | 29 |
| /rewards/ | 549784 | 417582 | 22973 | 23060 | 52 | 43 |
| /risk/ | 424085 | 374189 | 22973 | 23060 | 32 | 29 |
| /settings/ | 529326 | 411687 | 22973 | 23060 | 45 | 43 |
| /share/ | 562499 | 380876 | 22973 | 23060 | 52 | 40 |
| /terms/ | 424085 | 374189 | 22973 | 23060 | 32 | 29 |
| /token/ | 562499 | 380875 | 22973 | 23060 | 52 | 40 |
| /wallet/ | 562499 | 380875 | 22973 | 23060 | 52 | 40 |
| /welcome/ | 428967 | 379780 | 22973 | 23060 | 41 | 38 |

## Discover timing

Medians of three cold loads. Input delay runs from the event timestamp to processing start. Duration includes
processing and presentation. The test dismissed the release dialog before tapping Search. A single scripted
interaction does not establish field INP.

| Measure | Before | After | Target |
| --- | ---: | ---: | ---: |
| Largest contentful paint (ms) | 6160 | 4204 | < 1500 |
| Search input delay (ms) | 43 | 33 | < 100 |
| Search event duration (ms) | 80 | 56 | No target |
| Layout shift sum | 0.1113 | 0.1113 | 0 |

## What still costs time

Discover exceeded the 150 kB target. Even the terms page transfers 374189 B before interaction.
React DOM, Next navigation, shared shell controls and schema validation run on every terminal page. The client
fetches the pool list and release notices after hydration. The release dialog opens on the first visit. Median
paint missed 1.5 s, with individual results ranging from 3136 to 5420 ms. Announcement bars still push content down
as they arrive, and the footer moved in two of three runs. Reserving a guessed height would leave a gap for users
without notices.

The Discover and pool bootstrap and render groups contained no Privy, Solana, viem or Vela modules. The pool page
requests the chart when mounted. A real vendor sign-in and signing were outside this local mock run. No package was
replaced. Zod Mini cannot directly run the shared schemas, which use the classic chained API. The CSP still
disables runtime compilation. CSS grew by 87 B. The demo entry shows the unavailable state in production. The token
shell was tested without a token identity.

The pool stream test checked one socket and the unsubscribe and subscribe messages when the page became hidden and
visible. Rankings and account lists still require HTTP because their data is absent from that stream. The table
retains virtual rows and memoized metrics. This profile does not count React commits per tick.

The production build checks external startup JavaScript on all 22 entries. Adding another copy of the largest
Discover script under a new URL to a temporary export raised its compressed total to 523471 B and failed the 450000
B budget with exit 1.

## Largest modules

The Next.js analyzer ranks the ten largest JavaScript source modules in each route client bootstrap and render
groups. Sizes are minified bytes attributed by the analyzer before compression. Shared modules count once per
route. The browser table above is the authority for compressed bytes.

| ID | Module |
| ---: | --- |
| 1 | `next/dist/compiled/react-dom/cjs/react-dom-client.production.js` |
| 2 | `zod/v4/core/compile.js` |
| 3 | `@solana/transaction-messages/dist/index.browser.mjs` |
| 4 | `zod/v4/core/schemas.js` |
| 5 | `@solana/errors/dist/index.browser.mjs` |
| 6 | `sonner/dist/index.mjs` |
| 7 | `tailwind-merge/dist/bundle-mjs.mjs` |
| 8 | `@tanstack/virtual-core/dist/esm/index.js` |
| 9 | `zod/v4/classic/schemas.js` |
| 10 | `next/dist/compiled/react-server-dom-turbopack/cjs/react-server-dom-turbopack-client.browser.production.js` |
| 11 | `zod/v4/locales/zh-TW.js` |
| 12 | `next/dist/client/components/segment-cache/cache.js` |
| 13 | `src/features/shell/components/settings-controls.tsx` |
| 14 | `zod/v4/core/json-schema-processors.js` |
| 15 | `next/dist/client/components/segment-cache/scheduler.js` |
| 16 | `src/components/states/positions-skeleton.tsx` |
| 17 | `packages/schemas/src/public/market.ts` |
| 18 | `@radix-ui/react-collection/dist/index.mjs` |
| 19 | `src/components/identity/registry.ts` |
| 20 | `react-resizable-panels/dist/react-resizable-panels.js` |
| 21 | `src/features/share/components/share-card.tsx` |

Routes with the same ranking share a row. Each entry gives the module ID and size in bytes.

| Routes | Before | After |
| --- | --- | --- |
| / | 1 (203374), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 8 (28576), 9 (25280), 10 (24068) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 8 (28576), 9 (26276), 10 (24068), 12 (20287) |
| /404.html, /404/, /_not-found/, /legal/risk/, /legal/terms/, /privacy/, /risk/, /terms/ | 1 (203374), 2 (55928), 4 (42068), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287), 13 (18751), 14 (14152) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 15 (14030) |
| /alerts/, /rewards/ | 1 (203374), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 16 (15089) |
| /demo/, /preview/ | 1 (203374), 2 (55928), 4 (42068), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287), 13 (18751), 14 (14152) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 17 (18849) |
| /design/ | 1 (203374), 2 (55928), 4 (42068), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287), 13 (18751), 18 (16838) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 17 (25154), 10 (24068), 19 (23608) |
| /pool/ | 1 (203374), 20 (83141), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068) | 1 (203374), 20 (83141), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287) |
| /portfolio/ | 1 (203374), 20 (83141), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 21 (17059) |
| /positions/ | 1 (203374), 20 (83141), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 16 (15192) |
| /settings/ | 1 (203374), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 13 (18751) |
| /share/, /token/, /wallet/ | 1 (203374), 2 (55928), 3 (54160), 4 (42068), 5 (37378), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 15 (14030) |
| /welcome/ | 1 (203374), 2 (55928), 4 (42068), 6 (35212), 7 (29453), 9 (25280), 10 (24068), 12 (20287), 13 (18751), 16 (14986) | 1 (203374), 4 (40691), 6 (35212), 2 (33448), 7 (29453), 11 (29031), 9 (26276), 10 (24068), 12 (20287), 17 (18849) |

## Reproduce

Run from apps/web with NEXT_PUBLIC_MOCK_MODE=false, `NEXT_PUBLIC_SITE_ORIGIN=https://app.example.com`,
RAYON_NUM_THREADS=3 and NEXT_TELEMETRY_DISABLED=1. Copy the measurement script to the baseline revision and pass
`--baseline` there to skip assertions for the new focus and stream behaviour. Both runs collect the same metrics
before these assertions. It needs the installed Playwright Chromium browser and free loopback ports 4175 through
4177.

```sh
node scripts/clean-export.mjs && node scripts/build-worker.mjs && pnpm exec next build --analyze
node scripts/write-shells.mjs && node scripts/check-no-mock.mjs && node scripts/security-txt.mjs
node scripts/measure.mjs
```
