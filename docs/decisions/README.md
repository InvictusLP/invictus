# Decisions

One file per decision, numbered in the order it was made. A proposed ADR is revised until it is accepted; an accepted
one is changed only by a new ADR that supersedes it. Status is `Proposed`, `Accepted` or `Superseded by ADR-NNNN`.

| ADR | Decision | Status |
|---|---|---|
| [0001](ADR-0001.md) | Build from scratch on research, after the Invictus MVP | Accepted |
| [0002](ADR-0002.md) | pnpm workspaces and Turborepo | Accepted |
| [0003](ADR-0003.md) | Biome instead of ESLint and Prettier | Accepted |
| [0004](ADR-0004.md) | One strict TypeScript base | Accepted |
| [0005](ADR-0005.md) | CI on GitHub Actions with actions pinned by commit | Accepted |
| [0006](ADR-0006.md) | Chains are identified by CAIP-2; Robinhood is `eip155:4663` | Accepted |
| [0007](ADR-0007.md) | Research lives in its own repository | Accepted |
| [0008](ADR-0008.md) | Chain data is read over JSON-RPC, not HyperSync | Accepted |
| [0009](ADR-0009.md) | No indexing from genesis; index selectively | Accepted |
| [0010](ADR-0010.md) | Data reaches the app through nine paths, chosen by depth and freshness | Accepted |
| [0011](ADR-0011.md) | Each chain's head is followed at a cadence set by its block time | Accepted |
| [0012](ADR-0012.md) | Data is refreshed by read temperature: hot, warm, cooling, cold | Accepted |
| [0013](ADR-0013.md) | Positions are computed from pool events and shared pool reads | Accepted |
| [0014](ADR-0014.md) | Reads due at one block are coalesced across users into Multicall calls cut by request size | Accepted |
| [0015](ADR-0015.md) | Protocols plug in by math family, with verified ABIs | Accepted |
| [0016](ADR-0016.md) | Chain and provider capabilities are measured by probes, not assumed | Accepted |
| [0017](ADR-0017.md) | Wallet history is built from daily state snapshots, not from replaying pools | Accepted |
| [0018](ADR-0018.md) | dRPC is the EVM primary, Alchemy the EVM failover, Helius the Solana primary | Superseded by ADR-0078 |
| [0019](ADR-0019.md) | RPC calls go through one transport that routes, breaks circuits and guards head lag | Accepted |
| [0020](ADR-0020.md) | Token facts, security, routing and bridging come from third parties | Accepted |
| [0021](ADR-0021.md) | A pool's history is fetched back at most seven days | Accepted |
| [0022](ADR-0022.md) | Swaps show no trader identity; pools show a distinct-trader count | Accepted |
| [0023](ADR-0023.md) | Token creation time, creator and launchpad are derived from the chain | Accepted |
| [0024](ADR-0024.md) | Token security falls back to our own buy-and-sell simulation where providers do not answer | Accepted |
| [0025](ADR-0025.md) | One Postgres 18 with TimescaleDB on the INVICTUS server holds events, candles and app state | Accepted |
| [0026](ADR-0026.md) | Commits explain the code; documents hold only decisions | Accepted |
| [0027](ADR-0027.md) | Node and pnpm are pinned | Accepted |
| [0028](ADR-0028.md) | Internal packages use the `@invictus` scope | Accepted |
| [0029](ADR-0029.md) | Watched pools share one logs subscription each, reconciled every 30 seconds | Accepted |
| [0030](ADR-0030.md) | A chain's tail runs while anything on it is hot or warm, and fills its gap on restart | Accepted |
| [0031](ADR-0031.md) | Operation amounts come from a fresh simulation right before sending | Accepted |
| [0032](ADR-0032.md) | A deposit or swap is blocked for a honeypot or a suspect token and warns on taxes and authorities | Accepted |
| [0033](ADR-0033.md) | A pool is trusted only after its factory or manager is verified | Accepted |
| [0034](ADR-0034.md) | USD at a past block comes from reference pools read at that block | Accepted |
| [0035](ADR-0035.md) | Only P0 calls are hedged, at the primary's p95 | Accepted |
| [0036](ADR-0036.md) | Signed transactions are broadcast to several endpoints | Accepted |
| [0037](ADR-0037.md) | Candle intervals stop at one day | Accepted |
| [0038](ADR-0038.md) | The share card shows fee-claim times from the position's own events | Accepted |
| [0039](ADR-0039.md) | Raw pool events are kept thirty days | Accepted |
| [0040](ADR-0040.md) | Candles and stats are computed as events are ingested | Accepted |
| [0041](ADR-0041.md) | A closed position's replay is read once from archive state and kept with the position | Accepted |
| [0042](ADR-0042.md) | Candles of an hour or more and daily pool stats are kept as far back as the tail has them | Accepted |
| [0043](ADR-0043.md) | Third-party data is kept no longer than its provider's terms allow | Accepted |
| [0044](ADR-0044.md) | Closing an account keeps the user's data | Accepted |
| [0045](ADR-0045.md) | An operation's status follows its chain's own finality signals | Accepted |
| [0046](ADR-0046.md) | The backend keeps its own nonce per chain and address | Accepted |
| [0047](ADR-0047.md) | Network fees are estimated by each chain's own method, including L1 data | Accepted |
| [0048](ADR-0048.md) | Swaps and liquidity actions are sent privately where the chain has a private path | Accepted |
| [0049](ADR-0049.md) | An operation is idempotent from signing to finality | Accepted |
| [0050](ADR-0050.md) | Solana pools are followed by a transaction stream, with account subscriptions as the fallback | Accepted |
| [0051](ADR-0051.md) | Users' keys live in Privy embedded wallets or in the users' own wallets, never with INVICTUS | Accepted |
| [0052](ADR-0052.md) | Embedded wallets only sign; INVICTUS builds and sends the transaction | Accepted |
| [0053](ADR-0053.md) | INVICTUS signs nothing without the user's confirmation | Accepted |
| [0054](ADR-0054.md) | Ingested data above the safe head is provisional and rolled back on a reorg | Accepted |
| [0055](ADR-0055.md) | INVICTUS covers 31 deployments of 15 variants on seven chains | Accepted |
| [0056](ADR-0056.md) | The pool registry is built from each deployment's creation events since its deployment block | Accepted |
| [0057](ADR-0057.md) | Tokens carry one of four trust tiers, set by issuer publications and curated lists | Accepted |
| [0058](ADR-0058.md) | Canonical and bridged issuance come from the registry and are never added together | Accepted |
| [0059](ADR-0059.md) | A token's USD price comes from a reference route, not from the pool being viewed | Accepted |
| [0060](ADR-0060.md) | A pair is oriented once on the server and never flipped by a view | Accepted |
| [0061](ADR-0061.md) | Every transaction is decoded, validated and simulated before the user is asked to sign | Accepted |
| [0062](ADR-0062.md) | Sending out, key export and wallet ownership changes need a fresh step-up authentication | Accepted |
| [0063](ADR-0063.md) | One deployable runs every process, each with a role flag | Accepted |
| [0064](ADR-0064.md) | Work one process asks of another goes through a Redis-backed job queue with a shared contract | Accepted |
| [0065](ADR-0065.md) | Live data reaches browsers from an in-process aggregator; Redis pub/sub waits for measured need | Accepted |
| [0066](ADR-0066.md) | A tail's checkpoint advances by compare-and-swap on its revision | Accepted |
| [0067](ADR-0067.md) | The tail is our own code on the transport, not an indexer framework | Accepted |
| [0068](ADR-0068.md) | Load is bounded by configured limits, set from measurement before launch | Accepted |
| [0069](ADR-0069.md) | Development, staging and production are isolated from each other | Accepted |
| [0070](ADR-0070.md) | User data is recoverable to five minutes and back within an hour, proven by a restore drill | Accepted |
| [0071](ADR-0071.md) | An action on a chain and protocol is enabled only after a recorded full cycle | Accepted |
| [0072](ADR-0072.md) | Every upstream call is counted and compared with the cost model | Accepted |
| [0073](ADR-0073.md) | Local position values are checked against the contracts in production | Accepted |
| [0074](ADR-0074.md) | A sign-in wallet only signs the sign-in message and is never imported | Accepted |
| [0075](ADR-0075.md) | An operation is confirmed once in the app; the review popup is the user's preference | Accepted |
| [0076](ADR-0076.md) | A session ends after seven days without activity | Accepted |
| [0077](ADR-0077.md) | ABIs come from Sourcify, then Etherscan v2, then Blockscout; IDLs from the chain, then the protocol | Accepted |
| [0078](ADR-0078.md) | RPC calls fail over through four tiers: primary, secondary, free fallbacks, official | Accepted |
| [0079](ADR-0079.md) | Token avatars, descriptions and socials come from free sources in order, labeled by who declared them | Accepted |
| [0080](ADR-0080.md) | Each data path is served by the RPC methods listed for it | Accepted |
| [0081](ADR-0081.md) | Reads at a past block are pinned by block hash, except on HyperEVM, by number, and prove their block | Accepted |
| [0082](ADR-0082.md) | The Solana tail is TypeScript on Codama decoders generated from the on-chain IDLs | Accepted |
| [0083](ADR-0083.md) | A chain whose head stops is halted, not failed over, and its clocks stop with it | Accepted |
| [0084](ADR-0084.md) | Every gap in a tail is filled by one rule, from its cursor to the read head | Accepted |
