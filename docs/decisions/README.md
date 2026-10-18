# Decisions

One file per decision, numbered from the foundation outward and grouped by area. They were renumbered on 2026-10-18;
the last column gives each one's earlier number, which research written before that date cites. A proposed ADR is
revised until it is accepted; an accepted one is changed only by a new ADR that supersedes it. Status is `Proposed`,
`Accepted` or `Superseded by ADR-NNNN`.

## Foundation and process

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0001](ADR-0001.md) | Build from scratch on research, after the Invictus MVP | Accepted | 0001 |
| [0002](ADR-0002.md) | A value is exact or marked stale, unavailable or disputed; a missing value is never zero | Accepted | new |
| [0003](ADR-0003.md) | The first vertical slice is Robinhood with Uniswap v3 and v4 | Accepted | new |
| [0004](ADR-0004.md) | Research lives in its own repository | Accepted | 0007 |
| [0005](ADR-0005.md) | Commits explain the code; documents hold only decisions | Accepted | 0026 |
| [0006](ADR-0006.md) | Besides ADRs, the repository keeps one CLAUDE.md and one ARCHITECTURE.md | Accepted | new |

## Repository and tooling

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0007](ADR-0007.md) | pnpm workspaces and Turborepo | Accepted | 0002 |
| [0008](ADR-0008.md) | The workspace holds five apps and layered domain packages | Accepted | new |
| [0009](ADR-0009.md) | Internal packages are consumed as TypeScript source, with versions from one pnpm catalog | Accepted | new |
| [0010](ADR-0010.md) | Internal packages use the `@invictus` scope | Accepted | 0028 |
| [0011](ADR-0011.md) | Node and pnpm are pinned | Accepted | 0027 |
| [0012](ADR-0012.md) | One strict TypeScript base | Accepted | 0004 |
| [0013](ADR-0013.md) | Biome instead of ESLint and Prettier | Accepted | 0003 |
| [0014](ADR-0014.md) | Markdown is linted by markdownlint and its links are checked by lychee | Accepted | new |
| [0015](ADR-0015.md) | Import boundaries are checked by dependency-cruiser | Accepted | new |
| [0016](ADR-0016.md) | A dependency is added when it is first used, under pnpm's supply-chain settings | Accepted | new |
| [0017](ADR-0017.md) | CI fails on a high advisory in shipped code and on a license outside the allowed list | Accepted | new |
| [0018](ADR-0018.md) | Dependabot proposes dependency updates after a seven-day cooldown | Accepted | new |
| [0019](ADR-0019.md) | Every environment runs one container image, built once and deployed by digest | Accepted | new |
| [0020](ADR-0020.md) | Tests run on Vitest and fast-check, end to end on Playwright, with Postgres and Redis from Docker Compose | Accepted | new |
| [0021](ADR-0021.md) | Commit messages follow Conventional Commits, checked by commitlint | Accepted | new |
| [0022](ADR-0022.md) | A changelog is generated from commits at the first release to users | Accepted | new |
| [0023](ADR-0023.md) | Git hooks give fast feedback on what changed; CI is the gate | Accepted | new |
| [0024](ADR-0024.md) | Secrets are caught by gitleaks before a commit and in CI | Accepted | new |
| [0025](ADR-0025.md) | CI on GitHub Actions with actions pinned by commit | Accepted | 0005 |
| [0026](ADR-0026.md) | CI runs only what a change affects and never repeats work | Accepted | new |
| [0027](ADR-0027.md) | main changes only through pull requests that pass CI, merged by squash | Accepted | new |

## Technology stack

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0028](ADR-0028.md) | The server is TypeScript on Node 24, with Fastify, zod, pino and OpenTelemetry | Accepted | new |
| [0029](ADR-0029.md) | The web app is Next.js with React, Tailwind and shadcn, Vela charts and Privy | Accepted | new |
| [0030](ADR-0030.md) | The web app and the bot call the API through oRPC procedures defined contract-first in `contracts` | Accepted | new |
| [0031](ADR-0031.md) | contracts fixes conventions now and grows procedure by procedure with the slice | Accepted | new |
| [0032](ADR-0032.md) | viem reads EVM chains; @solana/kit and Codama read Solana; protocol SDKs only build transactions | Accepted | new |
| [0033](ADR-0033.md) | One Postgres 18 with TimescaleDB on the INVICTUS server holds events, candles and app state | Accepted | 0025 |
| [0034](ADR-0034.md) | The server reaches Postgres through pg and Kysely, with Kysely migrations | Accepted | new |
| [0035](ADR-0035.md) | Work one process asks of another goes through a Redis-backed job queue with a shared contract | Accepted | 0064 |
| [0036](ADR-0036.md) | Events leave Postgres through a transactional outbox | Accepted | new |
| [0037](ADR-0037.md) | Live data reaches browsers from an in-process aggregator; Redis pub/sub waits for measured need | Accepted | 0065 |
| [0038](ADR-0038.md) | One WebSocket per browser tab carries every live subscription | Accepted | new |

## Deployment and operations

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0039](ADR-0039.md) | Production runs on one Hetzner Cloud server with dedicated vCPUs, in Singapore | Accepted | new |
| [0040](ADR-0040.md) | One deployable runs every process, each with a role flag | Accepted | 0063 |
| [0041](ADR-0041.md) | Development, staging and production are isolated from each other | Superseded by ADR-0042 | 0069 |
| [0042](ADR-0042.md) | INVICTUS has two environments, local and production, isolated from each other | Accepted | new |
| [0043](ADR-0043.md) | Locally, Compose runs the infrastructure and mainnet forks, and the apps run from source or the image | Accepted | new |
| [0044](ADR-0044.md) | Production runs an image a maintainer approved, with migrations that allow rollback | Accepted | new |
| [0045](ADR-0045.md) | Production opens to an allowlist of maintainers, then by invitation | Accepted | new |
| [0046](ADR-0046.md) | The image is built in stages from a pruned workspace, with bundled server apps | Accepted | new |
| [0047](ADR-0047.md) | Images are kept in a registry on the production server | Accepted | new |
| [0048](ADR-0048.md) | GitHub Actions deploys to the server over SSH with Docker Compose, migrations first | Accepted | new |
| [0049](ADR-0049.md) | Load is bounded by configured limits, set from measurement before launch | Accepted | 0068 |
| [0050](ADR-0050.md) | User data is recoverable to five minutes and back within an hour, proven by a restore drill | Accepted | 0070 |
| [0051](ADR-0051.md) | Backups go to Backblaze B2 through pgBackRest, encrypted, off the server's provider | Accepted | new |
| [0052](ADR-0052.md) | Every upstream call is counted and compared with the cost model | Accepted | 0072 |
| [0053](ADR-0053.md) | Production telemetry goes to a hosted free tier; errors to Sentry; alerts to Telegram | Accepted | new |

## Chains and RPC

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0054](ADR-0054.md) | Chains are identified by CAIP-2; Robinhood is `eip155:4663` | Accepted | 0006 |
| [0055](ADR-0055.md) | Chain and provider capabilities are measured by probes, not assumed | Accepted | 0016 |
| [0056](ADR-0056.md) | Chain data is read over JSON-RPC, not HyperSync | Accepted | 0008 |
| [0057](ADR-0057.md) | dRPC is the EVM primary, Alchemy the EVM failover, Helius the Solana primary | Superseded by ADR-0058 | 0018 |
| [0058](ADR-0058.md) | RPC calls fail over through four tiers: primary, secondary, free fallbacks, official | Accepted | 0078 |
| [0059](ADR-0059.md) | RPC is used in three separated channels; users' own endpoints come later and only broadcast | Accepted | new |
| [0060](ADR-0060.md) | RPC calls go through one transport that routes, breaks circuits and guards head lag | Accepted | 0019 |
| [0061](ADR-0061.md) | Only P0 calls are hedged, at the primary's p95 | Accepted | 0035 |
| [0062](ADR-0062.md) | Each data path is served by the RPC methods listed for it | Accepted | 0080 |
| [0063](ADR-0063.md) | Reads at a past block are pinned by block hash, except on HyperEVM, by number, and prove their block | Accepted | 0081 |
| [0064](ADR-0064.md) | A chain whose head stops is halted, not failed over, and its clocks stop with it | Accepted | 0083 |

## Data paths and ingestion

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0065](ADR-0065.md) | No indexing from genesis; index selectively | Accepted | 0009 |
| [0066](ADR-0066.md) | Data reaches the app through nine paths, chosen by depth and freshness | Accepted | 0010 |
| [0067](ADR-0067.md) | Data is refreshed by read temperature: hot, warm, cooling, cold | Accepted | 0012 |
| [0068](ADR-0068.md) | Each chain's head is followed at a cadence set by its block time | Accepted | 0011 |
| [0069](ADR-0069.md) | Watched pools share one logs subscription each, reconciled every 30 seconds | Accepted | 0029 |
| [0070](ADR-0070.md) | A chain's tail runs while anything on it is hot or warm, and fills its gap on restart | Accepted | 0030 |
| [0071](ADR-0071.md) | The tail is our own code on the transport, not an indexer framework | Accepted | 0067 |
| [0072](ADR-0072.md) | Solana pools are followed by a transaction stream, with account subscriptions as the fallback | Accepted | 0050 |
| [0073](ADR-0073.md) | The Solana indexer follows pools with positions, viewed pools and a configured top list | Accepted | new |
| [0074](ADR-0074.md) | The Solana tail is TypeScript on Codama decoders generated from the on-chain IDLs | Accepted | 0082 |
| [0075](ADR-0075.md) | A tail's checkpoint advances by compare-and-swap on its revision | Accepted | 0066 |
| [0076](ADR-0076.md) | Every gap in a tail is filled by one rule, from its cursor to the read head | Accepted | 0084 |
| [0077](ADR-0077.md) | Ingested data above the safe head is provisional and rolled back on a reorg | Accepted | 0054 |
| [0078](ADR-0078.md) | Reads due at one block are coalesced across users into Multicall calls cut by request size | Accepted | 0014 |
| [0079](ADR-0079.md) | Candles and stats are computed as events are ingested | Accepted | 0040 |

## Retention

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0080](ADR-0080.md) | Raw pool events are kept thirty days | Accepted | 0039 |
| [0081](ADR-0081.md) | Candles of an hour or more and daily pool stats are kept as far back as the tail has them | Accepted | 0042 |
| [0082](ADR-0082.md) | Candle intervals stop at one day | Accepted | 0037 |
| [0083](ADR-0083.md) | A pool's history is fetched back at most seven days | Accepted | 0021 |
| [0084](ADR-0084.md) | A closed position's replay is read once from archive state and kept with the position | Accepted | 0041 |
| [0085](ADR-0085.md) | Third-party data is kept no longer than its provider's terms allow | Accepted | 0043 |
| [0086](ADR-0086.md) | Closing an account keeps the user's data | Accepted | 0044 |

## Protocols, pools and positions

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0087](ADR-0087.md) | INVICTUS covers 31 deployments of 15 variants on seven chains | Accepted | 0055 |
| [0088](ADR-0088.md) | Protocols plug in by math family, with verified ABIs | Accepted | 0015 |
| [0089](ADR-0089.md) | A pool is trusted only after its factory or manager is verified | Accepted | 0033 |
| [0090](ADR-0090.md) | The pool registry is built from each deployment's creation events since its deployment block | Accepted | 0056 |
| [0091](ADR-0091.md) | ABIs come from Sourcify, then Etherscan v2, then Blockscout; IDLs from the chain, then the protocol | Accepted | 0077 |
| [0092](ADR-0092.md) | Positions are computed from pool events and shared pool reads | Accepted | 0013 |
| [0093](ADR-0093.md) | Local position values are checked against the contracts in production | Accepted | 0073 |
| [0094](ADR-0094.md) | Wallet history is built from daily state snapshots, not from replaying pools | Accepted | 0017 |
| [0095](ADR-0095.md) | A pair is oriented once on the server and never flipped by a view | Accepted | 0060 |

## Tokens, prices and security

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0096](ADR-0096.md) | USD at a past block comes from reference pools read at that block | Accepted | 0034 |
| [0097](ADR-0097.md) | A token's USD price comes from a reference route, not from the pool being viewed | Accepted | 0059 |
| [0098](ADR-0098.md) | Tokens carry one of four trust tiers, set by issuer publications and curated lists | Accepted | 0057 |
| [0099](ADR-0099.md) | Canonical and bridged issuance come from the registry and are never added together | Accepted | 0058 |
| [0100](ADR-0100.md) | Token facts, security, routing and bridging come from third parties | Accepted | 0020 |
| [0101](ADR-0101.md) | Token creation time, creator and launchpad are derived from the chain | Accepted | 0023 |
| [0102](ADR-0102.md) | Token avatars, descriptions and socials come from free sources in order, labeled by who declared them | Accepted | 0079 |
| [0103](ADR-0103.md) | Token security falls back to our own buy-and-sell simulation where providers do not answer | Accepted | 0024 |
| [0104](ADR-0104.md) | A deposit or swap is blocked for a honeypot or a suspect token and warns on taxes and authorities | Accepted | 0032 |
| [0105](ADR-0105.md) | Swaps show no trader identity; pools show a distinct-trader count | Accepted | 0022 |
| [0106](ADR-0106.md) | The share card shows fee-claim times from the position's own events | Accepted | 0038 |

## Wallets and execution

| ADR | Decision | Status | Was |
|---|---|---|---|
| [0107](ADR-0107.md) | Users' keys live in Privy embedded wallets or in the users' own wallets, never with INVICTUS | Accepted | 0051 |
| [0108](ADR-0108.md) | Embedded wallets only sign; INVICTUS builds and sends the transaction | Accepted | 0052 |
| [0109](ADR-0109.md) | INVICTUS signs nothing without the user's confirmation | Accepted | 0053 |
| [0110](ADR-0110.md) | Users sign in with Google, Telegram or an external wallet, through Privy | Accepted | new |
| [0111](ADR-0111.md) | A sign-in wallet only signs the sign-in message and is never imported | Accepted | 0074 |
| [0112](ADR-0112.md) | An operation is confirmed once in the app; the review popup is the user's preference | Accepted | 0075 |
| [0113](ADR-0113.md) | A session ends after seven days without activity | Accepted | 0076 |
| [0114](ADR-0114.md) | Sending out, key export and wallet ownership changes need a fresh step-up authentication | Accepted | 0062 |
| [0115](ADR-0115.md) | Every transaction is decoded, validated and simulated before the user is asked to sign | Accepted | 0061 |
| [0116](ADR-0116.md) | Operation amounts come from a fresh simulation right before sending | Accepted | 0031 |
| [0117](ADR-0117.md) | An operation's status follows its chain's own finality signals | Accepted | 0045 |
| [0118](ADR-0118.md) | The backend keeps its own nonce per chain and address | Accepted | 0046 |
| [0119](ADR-0119.md) | Network fees are estimated by each chain's own method, including L1 data | Accepted | 0047 |
| [0120](ADR-0120.md) | Swaps and liquidity actions are sent privately where the chain has a private path | Accepted | 0048 |
| [0121](ADR-0121.md) | An operation is idempotent from signing to finality | Accepted | 0049 |
| [0122](ADR-0122.md) | Signed transactions are broadcast to several endpoints | Accepted | 0036 |
| [0123](ADR-0123.md) | An action on a chain and protocol is enabled only after a recorded full cycle | Accepted | 0071 |
