# Decisions

One file per decision, numbered from the foundation of the repository outward and grouped by area. A proposed ADR is
revised until it is accepted; an accepted one is changed only by a new ADR that supersedes it. Status is `Proposed`,
`Accepted` or `Superseded by ADR-NNNN`.

## Repository and tooling

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](ADR-0001.md) | Build from scratch on research, after the Invictus MVP | Accepted |
| [0002](ADR-0002.md) | Research lives in its own repository | Accepted |
| [0003](ADR-0003.md) | The code is proprietary: all rights reserved, no open-source license | Accepted |
| [0004](ADR-0004.md) | pnpm workspaces and Turborepo | Accepted |
| [0005](ADR-0005.md) | The workspace holds five apps and layered domain packages under the `@invictus` scope | Superseded by ADR-0170 |
| [0006](ADR-0006.md) | Internal packages are consumed as TypeScript source, with versions from one pnpm catalog | Accepted |
| [0007](ADR-0007.md) | Node and pnpm are pinned | Accepted |
| [0008](ADR-0008.md) | One strict TypeScript base | Accepted |
| [0009](ADR-0009.md) | Biome lints and formats the repository | Accepted |
| [0010](ADR-0010.md) | Markdown is linted by markdownlint and its links are checked by lychee | Accepted |
| [0011](ADR-0011.md) | Import boundaries are checked by dependency-cruiser | Accepted |
| [0012](ADR-0012.md) | A dependency is added when it is first used, under pnpm's supply-chain settings | Accepted |
| [0013](ADR-0013.md) | CI fails on a high advisory in shipped code and on a license outside the allowed list | Accepted |
| [0014](ADR-0014.md) | Dependabot proposes updates after a seven-day cooldown | Accepted |
| [0015](ADR-0015.md) | The supply chain is pinned and scanned from lockfile to image | Accepted |
| [0016](ADR-0016.md) | Tests run on Vitest, fast-check and Playwright; coverage is a floor that only rises | Accepted |
| [0017](ADR-0017.md) | Commits explain the code and follow Conventional Commits, checked by commitlint | Accepted |
| [0018](ADR-0018.md) | Pull requests stay small; dead code and known debt are not left implicit | Accepted |
| [0019](ADR-0019.md) | Besides ADRs, the repository keeps CLAUDE.md, ARCHITECTURE.md, runbooks and the security documents | Superseded by ADR-0172 |
| [0020](ADR-0020.md) | Git hooks give fast feedback on what changed; CI is the gate | Accepted |
| [0021](ADR-0021.md) | Secrets are caught by gitleaks before a commit and in CI | Accepted |
| [0022](ADR-0022.md) | CI runs on GitHub Actions, pinned by commit, and only for what a change affects | Accepted |
| [0023](ADR-0023.md) | `main` changes only through pull requests that pass CI, merged by squash | Accepted |

## Principles

| ADR | Decision | Status |
| --- | --- | --- |
| [0024](ADR-0024.md) | A value is exact or marked stale, unavailable or disputed; a missing value is never zero | Accepted |
| [0025](ADR-0025.md) | Closing an account keeps the user's data; only the user's erasure request removes it | Accepted |

## Auth and accounts

| ADR | Decision | Status |
| --- | --- | --- |
| [0026](ADR-0026.md) | Users' keys live in Privy embedded wallets or in the users' own wallets, never with INVICTUS | Accepted |
| [0027](ADR-0027.md) | Users sign in with Google, Telegram or an external wallet, through Privy, behind Turnstile | Accepted |
| [0028](ADR-0028.md) | A sign-in wallet only signs the sign-in message and is never imported | Accepted |
| [0029](ADR-0029.md) | Sessions are short-lived tokens verified on every request and end after seven idle days | Accepted |
| [0030](ADR-0030.md) | Sensitive actions need multi-factor step-up at the moment of the action | Superseded by ADR-0165 |
| [0031](ADR-0031.md) | Two roles, user and maintainer, checked on the server; every component has least privilege | Superseded by ADR-0173 |

## Security

| ADR | Decision | Status |
| --- | --- | --- |
| [0032](ADR-0032.md) | A threat model is kept per trust boundary and reviewed with every new surface | Accepted |
| [0033](ADR-0033.md) | Cloudflare fronts every public endpoint: DNS, TLS, WAF, rate limits and Turnstile | Accepted |
| [0034](ADR-0034.md) | The web app and the api send strict security headers; cookies and origins are locked down | Accepted |
| [0035](ADR-0035.md) | Every input is parsed by a strict schema; untrusted text is never markup | Accepted |
| [0036](ADR-0036.md) | Every request to a URL INVICTUS does not control goes through one guarded fetch | Accepted |
| [0037](ADR-0037.md) | Authorization is checked on the server and enforced again by row-level security | Accepted |
| [0038](ADR-0038.md) | Secrets live in one place per environment, have an owner and are rotated on a schedule | Accepted |
| [0039](ADR-0039.md) | Inbound webhooks are verified, deduplicated and compared in constant time | Accepted |
| [0040](ADR-0040.md) | The server is minimal, patched and reachable for administration only over a private network | Accepted |
| [0041](ADR-0041.md) | Data is encrypted in transit everywhere and at rest where it leaves the server | Accepted |

## Technology stack

| ADR | Decision | Status |
| --- | --- | --- |
| [0042](ADR-0042.md) | The server apps are TypeScript on Node 24, with Fastify, zod, pino and OpenTelemetry | Accepted |
| [0043](ADR-0043.md) | The web app is Next.js with React, Tailwind and shadcn, Vela charts and Privy | Superseded by ADR-0120 to ADR-0141 |
| [0044](ADR-0044.md) | The web app and the telegram app call the API through oRPC procedures defined contract-first | Accepted |
| [0045](ADR-0045.md) | `contracts` fixes conventions now and grows procedure by procedure | Accepted |
| [0046](ADR-0046.md) | HTTP follows its semantics: reads are cacheable GETs, writes are POSTs, errors use honest status codes | Accepted |
| [0047](ADR-0047.md) | One Postgres 18 with TimescaleDB on the server holds chain data and app state | Accepted |
| [0048](ADR-0048.md) | The server apps reach Postgres through pg and Kysely, with Kysely migrations | Accepted |
| [0049](ADR-0049.md) | Work one process asks of another goes through BullMQ with its contract in `contracts` | Accepted |
| [0050](ADR-0050.md) | Events leave Postgres through a transactional outbox | Accepted |
| [0051](ADR-0051.md) | Live data reaches each browser tab over one WebSocket from an in-process aggregator | Superseded by ADR-0158 |
| [0052](ADR-0052.md) | Product analytics run on PostHog Cloud EU, without personal data and after consent | Accepted |

## Data

| ADR | Decision | Status |
| --- | --- | --- |
| [0053](ADR-0053.md) | Connections to Postgres go through PgBouncer within a fixed budget, with timeouts on every session | Accepted |
| [0054](ADR-0054.md) | Tables use UUIDv7 keys, foreign keys, unique constraints for idempotency and no cascading deletes | Accepted |
| [0055](ADR-0055.md) | Queries are designed with their plans; migrations never lock a busy table | Accepted |
| [0056](ADR-0056.md) | Concurrent writes are decided by the database: isolation, locks and revisions | Accepted |
| [0057](ADR-0057.md) | Postgres is tuned and watched on one node; replicas and sharding wait for measured need | Accepted |

## Reliability

| ADR | Decision | Status |
| --- | --- | --- |
| [0058](ADR-0058.md) | Every outbound call has a timeout, bounded retries with jitter, a breaker and its own bulkhead | Accepted |
| [0059](ADR-0059.md) | Jobs are idempotent, bounded in retries and parked in a dead-letter queue when they keep failing | Accepted |
| [0060](ADR-0060.md) | Processes report liveness and readiness, shed load, and shut down gracefully | Accepted |
| [0061](ADR-0061.md) | Caches have explicit TTLs, invalidate by revision and coalesce misses | Superseded by ADR-0159 |

## Deployment and operations

| ADR | Decision | Status |
| --- | --- | --- |
| [0062](ADR-0062.md) | Production runs on one DigitalOcean Droplet with dedicated vCPUs, in Singapore | Accepted |
| [0063](ADR-0063.md) | Infrastructure is code in OpenTofu, with encrypted remote state | Accepted |
| [0064](ADR-0064.md) | One deployable runs every process, each with a role | Accepted |
| [0065](ADR-0065.md) | INVICTUS has two environments, local and production, isolated from each other | Accepted |
| [0066](ADR-0066.md) | Locally, Compose runs the infrastructure and mainnet forks; the apps run from source or the image | Accepted |
| [0067](ADR-0067.md) | Production runs an image a maintainer approved, with migrations that allow rollback | Accepted |
| [0068](ADR-0068.md) | Production opens to an allowlist of maintainers, then by invitation | Accepted |
| [0069](ADR-0069.md) | One image is built in stages from a pruned workspace and deployed by digest | Accepted |
| [0070](ADR-0070.md) | Images are kept in a registry on the production server | Accepted |
| [0071](ADR-0071.md) | GitHub Actions deploys over SSH with Docker Compose, migrations first | Accepted |
| [0072](ADR-0072.md) | Load is bounded by configured limits, set from measurement before launch | Accepted |
| [0073](ADR-0073.md) | Data loss is at most five minutes and service returns within an hour, from backups off the provider | Accepted |
| [0074](ADR-0074.md) | Production telemetry goes to Grafana Cloud and Sentry; alerts reach Telegram | Accepted |
| [0075](ADR-0075.md) | Service level objectives drive alerts and error budgets | Accepted |
| [0076](ADR-0076.md) | Incidents follow one process: severity, response, communication and a blameless postmortem | Accepted |
| [0077](ADR-0077.md) | Capacity is planned from load tests, soak tests and failure drills before launch | Accepted |
| [0078](ADR-0078.md) | Every paid service has a budget alert | Accepted |

## Privacy and compliance

| ADR | Decision | Status |
| --- | --- | --- |
| [0079](ADR-0079.md) | Personal data is minimised, inventoried and handled under Indonesian PDP law and the GDPR | Accepted |
| [0080](ADR-0080.md) | An erasure request removes a user's personal data; closing an account does not | Accepted |
| [0081](ADR-0081.md) | Security-relevant actions are written to an append-only audit log | Accepted |
| [0082](ADR-0082.md) | The domain refuses spoofed email even though INVICTUS sends none | Accepted |

## Roadmap

| ADR | Decision | Status |
| --- | --- | --- |
| [0083](ADR-0083.md) | The API is closed to third parties at launch but built public- and agent-ready | Accepted |

## Chains and RPC

| ADR | Decision | Status |
| --- | --- | --- |
| [0084](ADR-0084.md) | Chains are named by CAIP-2 and enter only after their capability probe passes | Accepted |
| [0085](ADR-0085.md) | viem reads EVM chains, @solana/kit with Codama decoders reads Solana; protocol SDKs only build transactions | Accepted |
| [0086](ADR-0086.md) | Chain data is read over JSON-RPC from four provider tiers, in three separated channels | Superseded by ADR-0182 |
| [0087](ADR-0087.md) | One RPC transport plans, routes, breaks circuits and coalesces reads; only P0 calls are hedged | Accepted |
| [0088](ADR-0088.md) | Reads at a past block are pinned by block hash, except on HyperEVM by number, and prove their block | Accepted |
| [0089](ADR-0089.md) | A chain whose head stops is halted, not failed over, and its clocks stop with it | Accepted |
| [0090](ADR-0090.md) | Every upstream call is counted and compared with the cost model | Accepted |

## Chain data and indexing

| ADR | Decision | Status |
| --- | --- | --- |
| [0091](ADR-0091.md) | Chains are indexed selectively, through nine data paths, each with its RPC methods | Accepted |
| [0092](ADR-0092.md) | Data is refreshed by read temperature; a chain's tail runs only while something on it is hot or warm | Superseded by ADR-0180 |
| [0093](ADR-0093.md) | Each EVM chain's head is followed at a cadence set by its block time | Accepted |
| [0094](ADR-0094.md) | Each tail is our own code with one cursor, advanced by compare-and-swap, and one rule for every gap | Accepted |
| [0095](ADR-0095.md) | Ingested data above the safe head is provisional and rolled back on a reorg | Accepted |
| [0096](ADR-0096.md) | Solana pools with positions, viewers or top volume are followed by a transaction stream | Superseded by ADR-0182 |
| [0097](ADR-0097.md) | Candles are computed at ingest; raw events stay 30 days, sub-hour candles 7 days, longer ones for good | Accepted |
| [0098](ADR-0098.md) | Wallet history comes from daily snapshots priced in the same call; closed-position replays are read once | Accepted |

## Protocols and positions

| ADR | Decision | Status |
| --- | --- | --- |
| [0099](ADR-0099.md) | INVICTUS covers 31 deployments of 15 protocol variants on seven chains | Accepted |
| [0100](ADR-0100.md) | Protocols plug in by math family, with ABIs and IDLs from verified sources, committed | Accepted |
| [0101](ADR-0101.md) | Pools are registered from creation events and trusted only after their factory is verified | Accepted |
| [0102](ADR-0102.md) | Positions are computed from pool events and shared pool reads, and checked against the contracts | Accepted |
| [0103](ADR-0103.md) | Swaps show no trader identity; pools show a distinct-trader count | Accepted |

## Tokens and prices

| ADR | Decision | Status |
| --- | --- | --- |
| [0104](ADR-0104.md) | A pair is oriented once on the server and never flipped by a view | Accepted |
| [0105](ADR-0105.md) | A token's USD price comes from reference routes, not from the pool being viewed | Accepted |
| [0106](ADR-0106.md) | Tokens carry one of four trust tiers, and canonical and bridged issuance are never added together | Accepted |
| [0107](ADR-0107.md) | Token facts, security, routing and bridging come from third parties, kept within their terms | Accepted |
| [0108](ADR-0108.md) | Token creation time, creator and launchpad are derived from the chain | Accepted |
| [0109](ADR-0109.md) | Token logos, descriptions and socials come from free sources in order, labelled by who declared them | Accepted |
| [0110](ADR-0110.md) | Every deposit or swap runs our own buy-and-sell simulation, and honeypots and suspect tokens are blocked | Accepted |

## Operations

| ADR | Decision | Status |
| --- | --- | --- |
| [0111](ADR-0111.md) | INVICTUS builds and sends transactions; the wallet signs only after one confirmation in the app | Accepted |
| [0112](ADR-0112.md) | Every transaction is decoded, validated and simulated from fresh state before it is signed | Accepted |
| [0113](ADR-0113.md) | An operation's status follows its chain's own finality signals | Accepted |
| [0114](ADR-0114.md) | The backend keeps its own nonce per chain and address | Accepted |
| [0115](ADR-0115.md) | Network fees are estimated by each chain's own method, including L1 data | Accepted |
| [0116](ADR-0116.md) | Signed transactions fan out to several endpoints, privately where the chain has a private path | Superseded by ADR-0179 |
| [0117](ADR-0117.md) | An operation is idempotent from signing to finality | Accepted |
| [0118](ADR-0118.md) | An action on a chain and protocol is enabled only after a recorded full cycle | Accepted |

## Delivery

| ADR | Decision | Status |
| --- | --- | --- |
| [0119](ADR-0119.md) | The first vertical slice is Robinhood with Uniswap v3 and v4 | Accepted |

## Web app: foundation

| ADR | Decision | Status |
| --- | --- | --- |
| [0120](ADR-0120.md) | The web app is Next.js 16 on React 19, served by its own server in the image | Accepted |
| [0121](ADR-0121.md) | invictus-web moves in with its history and is brought to these decisions in steps | Accepted |
| [0122](ADR-0122.md) | Public pages render on the server per request; signed-in screens render in the browser | Accepted |
| [0123](ADR-0123.md) | The web app is organized by feature, with routes thin and no business logic in the browser | Accepted |

## Web app: design

| ADR | Decision | Status |
| --- | --- | --- |
| [0124](ADR-0124.md) | Styling is Tailwind CSS 4 over design tokens held as CSS variables | Accepted |
| [0125](ADR-0125.md) | Components are shadcn on Radix, owned in the repository | Accepted |
| [0126](ADR-0126.md) | Price charts are Vela, loaded only where a chart is shown | Accepted |

## Web app: data and state

| ADR | Decision | Status |
| --- | --- | --- |
| [0127](ADR-0127.md) | Server data lives in TanStack Query, fetched through the oRPC client | Accepted |
| [0128](ADR-0128.md) | One live client per tab feeds live topics into the query cache | Accepted |
| [0129](ADR-0129.md) | State that belongs in the address lives in the URL; other client state stays local | Accepted |
| [0130](ADR-0130.md) | Forms use react-hook-form with the zod schemas of `contracts` | Accepted |
| [0131](ADR-0131.md) | Long lists are TanStack Table with virtualized rows | Accepted |
| [0132](ADR-0132.md) | Values are formatted in one place and always show their state | Accepted |
| [0133](ADR-0133.md) | The browser signs through Privy and wagmi and never builds a transaction | Accepted |

## Web app: interaction

| ADR | Decision | Status |
| --- | --- | --- |
| [0134](ADR-0134.md) | An operation moves through review, confirmation, signing and status in one tray | Accepted |
| [0135](ADR-0135.md) | Every screen handles loading, signed-out, empty, failed and partial states | Accepted |
| [0136](ADR-0136.md) | Notifications reach users in the app and on Telegram, by their choice per alert | Accepted |

## Web app: quality

| ADR | Decision | Status |
| --- | --- | --- |
| [0137](ADR-0137.md) | The web app meets WCAG 2.2 AA | Accepted |
| [0138](ADR-0138.md) | Every screen works on phone, tablet and desktop | Accepted |
| [0139](ADR-0139.md) | The web app keeps Core Web Vitals good and its bundles within a budget that only shrinks | Accepted |
| [0140](ADR-0140.md) | Public pages carry metadata, preview images and a sitemap | Accepted |
| [0141](ADR-0141.md) | The web app is tested by components, by browser flows on the mock runtime, and by screenshots | Accepted |

## Product rules

| ADR | Decision | Status |
| --- | --- | --- |
| [0142](ADR-0142.md) | INVICTUS charges a swap fee, a platform fee and a performance fee, each shown before confirmation | Accepted, partly superseded by ADR-0186 |
| [0143](ADR-0143.md) | Rewards are six volume tiers, referral shares, points, quests and a pseudonymous leaderboard | Accepted, partly superseded by ADR-0186 |
| [0176](ADR-0176.md) | Traders publish their record on purpose, and a copy runs only as the follower's own confirmed or automated action | Accepted |
| [0144](ADR-0144.md) | Claims are payout records paid by a maintainer from the treasury, then proven on chain | Accepted, partly superseded by ADR-0187 |
| [0145](ADR-0145.md) | The treasury and the fee address are multisig wallets held by the maintainers | Accepted, partly superseded by ADR-0187 |
| [0146](ADR-0146.md) | Results come from a ledger, with deposits valued at their block and an exact split of the result | Accepted |
| [0147](ADR-0147.md) | Wallets are created or imported through Privy only, at most five per family | Superseded by ADR-0166 |
| [0148](ADR-0148.md) | Access is by invitation at launch, managed through an admin API with its dashboard elsewhere | Superseded by ADR-0173 |
| [0149](ADR-0149.md) | The telegram app is a keyless client of the api that pulls its deliveries | Accepted |
| [0150](ADR-0150.md) | Video result cards are rendered from uploads in an isolated worker and served from another origin | Superseded by ADR-0163 |

## Delivery process

| ADR | Decision | Status |
| --- | --- | --- |
| [0151](ADR-0151.md) | Requirements live in `docs/requirements` with stable ids, traced to ADRs and tests | Accepted |
| [0152](ADR-0152.md) | Every pull request carries its plan, tier, security impact and evidence | Accepted |
| [0153](ADR-0153.md) | No change is merged on its author's review alone | Superseded by ADR-0171 |
| [0154](ADR-0154.md) | Releases follow semantic versions by milestone, tagged on `main` with notes and a rollback plan | Accepted |
| [0155](ADR-0155.md) | Delivery is measured by the four DORA metrics | Accepted |
| [0156](ADR-0156.md) | Issues are labelled and triaged weekly; security reports arrive privately | Accepted |
| [0157](ADR-0157.md) | Failures become standing rules in `CLAUDE.md` | Accepted |

## Serving hot data

| ADR | Decision | Status |
| --- | --- | --- |
| [0158](ADR-0158.md) | Live updates cross processes over Redis pub/sub, with the latest state of each topic kept in Redis | Accepted |
| [0159](ADR-0159.md) | Each read tier is served from its own layer; Postgres serves cold reads and rebuilds | Accepted |

## Design documents

| ADR | Decision | Status |
| --- | --- | --- |
| [0160](ADR-0160.md) | Diagrams are Mermaid sources in `docs/design/diagrams`, shown in Markdown and rendered in CI | Accepted |
| [0161](ADR-0161.md) | Each app and package has a component spec, and each external service a dependency interface | Accepted |
| [0162](ADR-0162.md) | A release passes a verification gate shown by verbatim evidence | Accepted |

## Owner decisions and Privy's terms

| ADR | Decision | Status |
| --- | --- | --- |
| [0163](ADR-0163.md) | Replay cards are animations drawn in the browser from the position's own data; nothing is uploaded | Accepted |
| [0164](ADR-0164.md) | Display currencies use CoinGecko's exchange rates, refreshed hourly, labelled with their time | Accepted |
| [0165](ADR-0165.md) | Step-up is a signed one-time challenge from an embedded wallet enrolled in multi-factor | Accepted |
| [0166](ADR-0166.md) | A private key is imported on an isolated page, held only in that page's memory and passed to Privy | Accepted |
| [0167](ADR-0167.md) | Automation acts through a Privy signer bound by a policy the user approves, off until legal review | Accepted |
| [0168](ADR-0168.md) | Sanctioned jurisdictions are blocked at the edge and sanctioned addresses are refused | Accepted |
| [0169](ADR-0169.md) | A lost queue is rebuilt from Postgres | Accepted |
| [0170](ADR-0170.md) | The workspace holds five apps and layered domain packages; `wallets` holds no authority over users' wallets | Superseded by ADR-0174 |
| [0171](ADR-0171.md) | A change is checked by CI and its author; complex changes need the owner's approval | Accepted |
| [0172](ADR-0172.md) | Agent guidance lives in AGENTS.md, at the root and in every app and package; CLAUDE.md only imports it | Accepted |
| [0173](ADR-0173.md) | Maintainers work only through an admin app on the tailnet, and are not user accounts | Accepted, partly superseded by ADR-0205 |
| [0174](ADR-0174.md) | The workspace holds six apps and layered packages, with `ui` shared by web and admin | Accepted, partly superseded by ADR-0205 |
| [0205](ADR-0205.md) | The maintainers' app is named console, and shares the web app's shell through `ui` | Accepted |

## Data model

| ADR | Decision | Status |
| --- | --- | --- |
| [0175](ADR-0175.md) | The schema is grouped by domain, owned per principal, and keeps foreign keys off hypertables | Accepted |
| [0177](ADR-0177.md) | Every figure keeps its source and time; chain data is the record and providers fill what the chain lacks | Accepted |
| [0178](ADR-0178.md) | USD candles are valued swap by swap at ingest, for both tokens, with their coverage | Accepted |
| [0179](ADR-0179.md) | Signed transactions fan out with the same bytes; front-runnable ones go private, and on Robinhood to its sequencer | Accepted |
| [0180](ADR-0180.md) | Chain figures refresh on their pool's events, within a wait bounded by the pool's activity | Accepted |
| [0181](ADR-0181.md) | Discover ranks pools by stored scores: security gates, an organic score from chain data, and trending growth | Proposed |
| [0182](ADR-0182.md) | Solana reads go to Triton One first and Helius second; the tiers and the Solana stream are otherwise unchanged | Accepted |
| [0183](ADR-0183.md) | The api serves 53 routes over few resources; options are parameters and on-chain actions are one operation | Accepted |
| [0184](ADR-0184.md) | An EVM event's identity and time do not depend on the endpoint that served it | Accepted |
| [0185](ADR-0185.md) | A value read from a preconfirmation is `provisional` until its block is sealed | Accepted |
| [0186](ADR-0186.md) | Fees by token category in the route, automation from 3%, rewards from the platform fee only | Accepted, partly superseded by ADR-0188 |
| [0187](ADR-0187.md) | A 1-of-1 Safe or Squads fee address, and claims paid automatically from a capped payout wallet | Accepted |
| [0188](ADR-0188.md) | A flat 0.10% platform fee; referral levels rise 3 points, a referred user gets 10% off, cashback up to 10% | Accepted |
| [0189](ADR-0189.md) | A quote refreshes on its pool's swaps, is signed within 20 seconds, with slippage by token category | Accepted |

## Decision records

| ADR | Decision | Status |
| --- | --- | --- |
| [0206](ADR-0206.md) | An ADR records only what is costly to reverse; detail lives in config, the contract and tests | Accepted |
