# Web startup costs

## Terms at e4b8abd6

The browser transferred 374189 B of JavaScript. The first five chunks cost 137633 B, including React DOM,
the Next router, startup instrumentation and the chunk loader. The main Zod chunk cost 89935 B. The remaining
146621 B came from the terminal providers, the route error and not-found boundaries and their dependencies.
Every page mounted account and consent providers. Even the root error components imported the terminal frame.

Each row is one actual response in Chromium at Brotli quality 4. Labels describe the main contents using the Next
analyzer and the emitted scripts. Each byte count belongs to the complete compressed file because its modules
share a compression dictionary.

| Chunk | Bytes | Main contents |
| --- | ---: | --- |
| `0no9d9l3vsnio.js` | 7579 | Zod core utilities and Next error handling |
| `3dxnd5_qyhs0d.js` | 8624 | React and navigation |
| `074d4-4ocs2fx.js` | 73296 | React DOM client and Next app entry |
| `33s13-2a2jt8f.js` | 44166 | Next router cache and React Server Components client |
| `turbopack-2u1d16houkiyo.js` | 3968 | Turbopack runtime |
| `3uo-br8xxt3gz.js` | 6498 | Next layout router and account schemas |
| `1_i_bed27q42q.js` | 7162 | Query client, settings schemas and consent |
| `1b7bnzggssdmy.js` | 8725 | Floating UI positioning |
| `3lmuixaj89opi.js` | 13699 | Pool list schemas, common schemas and URL state |
| `0s18in37ruznc.js` | 9285 | Pool detail schemas, query utilities and live client |
| `3b2x0b0qq4vz1.js` | 89935 | Zod schemas, compiler, JSON processors and locales |
| `11nkk16uiqvlo.js` | 9282 | Tailwind Merge and clsx |
| `15ot0xy-3cynj.js` | 12123 | Radix tooltip, dismissable layer and popper |
| `0ob40zdmzmebp.js` | 12736 | Sonner, toast UI and icons |
| `1pjjvfob9jzaj.js` | 7921 | TanStack query, observer and retry |
| `09egw-uvi5p4d.js` | 10098 | TanStack mutation, Floating UI React and Radix slot |
| `3l8sed1tkbdvh.js` | 1265 | Terminal frame and route error |
| `0rqhd6drhbavn.js` | 8065 | URL state and Next Image |
| `3zj9mx2fbqsd6.js` | 13988 | Asset registry, status bar and Radix dialog |
| `17702wzmvwn8k.js` | 14014 | Release dialog, alerts schemas and inbox |
| `1bfyawaweir1f.js` | 1289 | Not-found boundary and terminal frame |
| `3kl1m70pt2_u4.js` | 1394 | Global error and recovery shell |
| `1sdmec_jmb32m.js` | 9077 | Scroll lock, focus guards, visibility and preferences hooks |

## Cold visits by route

The same Chromium profile as [the earlier run](first-load.md) opened 22 page entries on a local production export.
All API data came from the frozen loopback mock. These are external response bytes reported by Resource Timing. The
first column per metric is the previous export at Brotli 4. The next two give the new export using the original
Brotli 4 compression and then the precompressed Brotli 11 responses shipped by the image. Request counts include
HTML and API reads before interaction.

| Route | JS before | JS 4 | JS 11 | CSS before | CSS 4 | CSS 11 | Requests before | Requests 4 | Requests 11 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| / | 433536 | 364537 | 314084 | 23060 | 23045 | 18762 | 56 | 50 | 50 |
| /404.html | 374313 | 0 | 0 | 23060 | 23045 | 18762 | 36 | 6 | 6 |
| /404/ | 374313 | 0 | 0 | 23060 | 23045 | 18762 | 36 | 6 | 6 |
| /_not-found/ | 374313 | 0 | 0 | 23060 | 23045 | 18762 | 36 | 6 | 6 |
| /alerts/ | 396083 | 327237 | 281876 | 23060 | 23045 | 18762 | 41 | 33 | 33 |
| /demo/ | 374313 | 167990 | 143862 | 23060 | 23045 | 18762 | 36 | 17 | 17 |
| /design/ | 378999 | 308496 | 265537 | 23060 | 23045 | 18762 | 32 | 28 | 28 |
| /legal/risk/ | 374189 | 0 | 0 | 23060 | 23045 | 18762 | 29 | 5 | 5 |
| /legal/terms/ | 374189 | 0 | 0 | 23060 | 23045 | 18762 | 29 | 5 | 5 |
| /pool/ | 583981 | 523188 | 678324 | 23060 | 23045 | 18762 | 61 | 54 | 56 |
| /portfolio/ | 454608 | 392755 | 338548 | 23060 | 23045 | 18762 | 45 | 39 | 39 |
| /positions/ | 438788 | 370765 | 319770 | 23060 | 23045 | 18762 | 45 | 37 | 37 |
| /preview/ | 384773 | 220028 | 188439 | 23060 | 23045 | 18762 | 32 | 20 | 20 |
| /privacy/ | 374189 | 0 | 0 | 23060 | 23045 | 18762 | 29 | 5 | 5 |
| /rewards/ | 417582 | 354160 | 305087 | 23060 | 23045 | 18762 | 43 | 36 | 36 |
| /risk/ | 374189 | 0 | 0 | 23060 | 23045 | 18762 | 29 | 5 | 5 |
| /settings/ | 411687 | 343214 | 295831 | 23060 | 23045 | 18762 | 43 | 36 | 36 |
| /share/ | 380876 | 312409 | 268926 | 23060 | 23045 | 18762 | 40 | 33 | 33 |
| /terms/ | 374189 | 0 | 0 | 23060 | 23045 | 18762 | 29 | 5 | 5 |
| /token/ | 380875 | 312409 | 268924 | 23060 | 23045 | 18762 | 40 | 33 | 33 |
| /wallet/ | 380875 | 312409 | 268923 | 23060 | 23045 | 18762 | 40 | 33 | 33 |
| /welcome/ | 379780 | 313183 | 269713 | 23060 | 23045 | 18762 | 38 | 31 | 31 |

The pool entry includes the first result on Discover. Two asynchronous Vela chart scripts finished within the
Brotli 11 measurement window and outside the Brotli 4 window. They transferred 170292 and 57046 B. The same
set of scripts observed at Brotli 4 totals 450986 B in the Brotli 11 export. The table keeps the actual transfers.

## Discover on a phone

Medians of three cold visits to Discover. The browser used 390 by 844 CSS pixels at scale 2, touch, 4x CPU
slowdown, 80 ms latency and 8 Mbit/s down on a shared laptop. Input delay is from one Search tap and does not
establish field INP. The layout shift sum includes opening Search.

| Measure | Before | Brotli 4 | Brotli 11 | Goal |
| --- | ---: | ---: | ---: | ---: |
| External JavaScript (B) | 433536 | 364537 | 314084 | 230000 |
| Largest contentful paint (ms) | 4204 | 4776 | 4052 | < 2500 |
| Search delay (ms) | 33 | 70 | 121 | < 100 |
| Search duration (ms) | 56 | 120 | 144 | None |
| Layout shift sum | 0.1113 | 0 | 0 | 0 |

## Results and limits

The pool list dropped from 433536 B to 364537 B at Brotli 4. Brotli 11 brings it to 314084 B, still 84084 B over
the 230 kB target. The five existing Next, React, instrumentation and Turbopack chunks alone cost 117817 B at
Brotli 11. Discover also runs the table, query cache, controls and wire validators. The shared schemas now import
named builders. The analyzer shows English as the only remaining Zod locale. The classic constructors import the
JSON Schema processors and conversion code (12268 and 8965 minified bytes). Import changes alone did not eliminate
these. All boundary parses remain in place and the generated OpenAPI document is unchanged.

Both runs recorded zero layout shift. Paint missed 2.5 s at both compression levels. The response starts from a
preload but the static HTML has no market values. Hydration, validation and rendering still precede visible prices.
The browser loaded no release dialog on a first visit. Timing varied substantially on the shared machine. Brotli 11
paint took 3120, 4052 and 8036 ms. Its Search delays were 124, 57 and 121 ms. Brotli 4 paint took 4776, 5340 and
3932 ms. Its Search delays were 70, 110 and 53 ms. These measurements cannot isolate the effect of compression on
CPU time. The default page preload can cost an extra request when a URL or saved preference selects a different
view.

CI measures each external script and script preload once in the HTML using its actual .br file. Each limit is the
observed startup size plus 3%, rounded up. Asynchronous resources may raise the browser total. Duplicating the
largest script in a temporary Discover export raised the total to 376846 B and failed the 323507 B budget with exit
1.

## Largest modules

The analyzer reports minified source bytes before compression. Both compression levels serve the same modules.
Static documents ship no external JavaScript. The standalone 404 has one inline history button handler covered by
the page CSP. Module IDs below identify the ten largest sources in bootstrap and render chunks. Equal rankings
share a row.

| ID | Module |
| ---: | --- |
| 1 | `next/dist/compiled/react-dom/cjs/react-dom-client.production.js` |
| 2 | `zod/v4/core/schemas.js` |
| 3 | `sonner/dist/index.mjs` |
| 4 | `zod/v4/core/compile.js` |
| 5 | `tailwind-merge/dist/bundle-mjs.mjs` |
| 6 | `zod/v4/locales/zh-TW.js` |
| 7 | `@tanstack/virtual-core/dist/esm/index.js` |
| 8 | `zod/v4/classic/schemas.js` |
| 9 | `next/dist/compiled/react-server-dom-turbopack/cjs/react-server-dom-turbopack-client.browser.production.js` |
| 10 | `next/dist/client/components/segment-cache/cache.js` |
| 11 | `next/dist/client/components/segment-cache/scheduler.js` |
| 12 | `zod/v4/core/api.js` |
| 13 | `zod/v4/core/util.js` |
| 14 | `src/components/states/positions-skeleton.tsx` |
| 15 | `src/api/error-cases.ts` |
| 16 | `packages/schemas/src/public/market.ts` |
| 17 | `@floating-ui/core/dist/floating-ui.core.mjs` |
| 18 | `next/dist/client/components/render-tree.js` |
| 19 | `@radix-ui/react-tooltip/dist/index.mjs` |
| 20 | `src/components/identity/registry.ts` |
| 21 | `packages/schemas/src/public/pool-detail.ts` |
| 22 | `packages/schemas/src/public/pools.ts` |
| 23 | `react-resizable-panels/dist/react-resizable-panels.js` |
| 24 | `src/features/pool/components/pool-panel.tsx` |
| 25 | `src/features/share/components/share-card.tsx` |
| 26 | `zod/v4/core/json-schema-processors.js` |
| 27 | `src/features/shell/components/settings-controls.tsx` |
| 28 | `@radix-ui/react-dismissable-layer/dist/index.mjs` |

| Routes | Before | After |
| --- | --- | --- |
| / | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 7 (28576), 8 (26276), 9 (24068), 10 (20287) | 1 (203374), 2 (40621), 5 (29453), 7 (28576), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 13 (13642) |
| /404.html, /404/, /_not-found/, /legal/risk/, /legal/terms/, /privacy/, /risk/, /terms/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 11 (14030) | None |
| /alerts/, /rewards/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 14 (15089) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 13 (13642), 15 (12413) |
| /demo/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 16 (18849) | 1 (203374), 5 (29453), 9 (24068), 10 (20287), 11 (14030), 13 (13642), 17 (10496), 18 (9961), 15 (9411), 19 (8442) |
| /design/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 16 (25154), 9 (24068), 20 (23608) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 19 (25326), 9 (24068), 20 (23608), 10 (20287), 21 (19040), 22 (18270) |
| /pool/ | 1 (203374), 23 (83141), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287) | 1 (203374), 23 (83141), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 24 (13745) |
| /portfolio/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 25 (17059) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 25 (17095), 11 (14030), 12 (13877), 13 (13642) |
| /positions/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 14 (15192) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 13 (13642), 15 (12413) |
| /preview/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 16 (18849) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 13 (13642), 26 (12268) |
| /settings/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 27 (18751) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 27 (18751), 11 (14030), 12 (13877), 13 (13642) |
| /share/, /token/, /wallet/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 11 (14030) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 9 (24068), 10 (20287), 11 (14030), 12 (13877), 13 (13642), 15 (12413) |
| /welcome/ | 1 (203374), 2 (40691), 3 (35212), 4 (33448), 5 (29453), 6 (29031), 8 (26276), 9 (24068), 10 (20287), 16 (18849) | 1 (203374), 2 (40621), 5 (29453), 8 (26424), 19 (25326), 9 (24068), 10 (20287), 21 (19040), 22 (18270), 28 (16053) |

## Reproduce

Use the environment and production analysis build in [the earlier report](first-load.md) from apps/web. The earlier
export was measured at e4b8abd6. For the new export, after generating shells and security metadata run the
following commands. The measurement script asserts that the first pool request starts in HTML, runs once and
supplies rows. It checks the first visit and a simulated return from an earlier release, keyboard operation of the
menu and panels, and the pool socket subscription on visibility changes.

```sh
node scripts/precompress.mjs
node scripts/check-budgets.mjs
node scripts/measure.mjs
node scripts/measure.mjs --brotli4
```
