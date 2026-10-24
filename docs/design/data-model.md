# Data model (draft)

**Draft for the owner's review.** One Postgres 18 with TimescaleDB (ADR-0047). Schemas follow domains. The evidence is
in `invictus-research`:

- `2026-10-data-model`: the facts per chain, protocol and pool kind that this model answers, and the schema tried on a
  real database;
- `2026-10-schema-practices`: keys, row-level security and hypertables, measured.

The diagrams are generated from that schema's catalog. A table outside a diagram's schema appears as `schema_table`,
without columns.

## Correct on every chain, protocol and pool

| Axis | Modelled as | Why (research) |
| --- | --- | --- |
| Chain | `network.chains`: CAIP-2 id, slug, VM, confirmations, reorg window, `traits` | Finality, reorg depth and block time differ per chain |
| Event identity and order | Identity `(chain, block hash, tx hash or signature, ordinal within the transaction)`; order `(block or slot, tx index, event index)` as one read gives them | A log's index within its block depends on the node on HyperEVM (system transactions), its place within its transaction does not (ADR-0184); Solana orders events by instruction within a transaction; slots are skipped |
| Protocol | `dex.protocols` → `dex.variants` → `dex.deployments` (one variant on one chain, with a slug) → `dex.contracts` by role | Pancake Infinity is a vault, two pool managers and two position managers; a pool link names the deployment |
| Math family | `variants.family`, copied onto pools by a composite foreign key so checks can use it | `reserve`, `tick`, `bin`, `ranged` (DAMM v2) |
| Where a pool lives | `variants.pool_model`; a check ties the pool reference's length to it | 20-byte contract, 32-byte singleton id, 32-byte Solana account |
| Fees | `pools.fee_kind` and `fee_ppb`; the current fee in `pool_state`; the fee of each swap when its event carries it | Fixed, mutable, dynamic or scheduled. Meteora counts in billionths, so pips would round |
| Where fees accrue | `variants.fees_accrue` | Claimable, inside reserves, or inside bins |
| What a position is | `variants.position_model`, copied onto positions | `lp_token`, `nft`, `bin_shares` (shares per owner and bin), `account` |
| Staking | `positions.custody` and `incentive_id`; the `owner` stays the user | A staked Slipstream NFT is held by the gauge and earns AERO instead of fees |
| Model-specific state | `positions.state`, `pool_state.extra`, `pools.params` | DAMM v2 locked and vested parts, fee checkpoints, kLast, fee split |
| Hooks | `dex.hooks` with `returns_delta` | A hook that returns a delta on removal is valued by simulation |
| Ranges that change | `market.position_ranges`: every range a position had, from its block, with the cause (open, resize, rebalance) | A DLMM position is resized to up to 1,400 bins or rebalanced in place, keeping its account; a v3 position never changes range |
| Liquidity of any shape | `market.position_bins` holds the real shares per bin, never a strategy's name; `account.liquidity_shapes` holds a user's own distribution in bins, tick spacings or price percent | DLMM takes explicit amounts or weights per bin (`add_liquidity2`, `add_liquidity_by_weight2`); spot, curve and bid-ask are presets. DLMM Pro (announced 2026-10-06) builds on this |
| Onchain limit orders | `market.limit_orders` and `limit_order_levels`, on bins or ticks, with placed, unfilled and filled amounts | Meteora DLMM's `LimitOrder` accounts; limit-order hooks on v4 and Infinity |
| Delegation and locks | `positions.operator`; `locked_until_at` or `locked_until_block` | A DLMM position can name an operator and a lock point; DAMM v2 positions can be locked |
| Pools that open later | `pools.trading_starts_at` or `trading_starts_block` | Launch pools activate at a slot or a time; a pool is listed before then but takes no deposit |
| One asset, many forms | `tokens.equivalent_id` as `wrapper` or `interface`; `asset.groups` across chains | ETH and WETH, SOL and WSOL, Arc's native USDC (18 decimals) and its ERC-20 (6) |
| Decimals | Per token row | USDC is 6 on Base and 18 on BSC |
| Pairs | Members are tokens without an equivalent, so v3 WETH/USDC and v4 ETH/USDC are one market. Orientation is locked, with reason, confidence and registry version; a flip is a row of `orientation_changes` | ADR-0104 |
| Prices | Square-root prices stored as the protocol stores them; the Q format is in the variant's traits | Q64.96 on EVM, Q64.64 on Solana |
| USD candles | Each candle stores the USD OHLC of token0 and of token1, each swap valued at its own moment, with `usd_coverage` | Multiplying the quote candle by the quote's USD candle misses high and low by more than 0.5% from one hour up (`2026-10-usd-candles`) |

Adding a chain, a deployment or a variant adds rows; a migration is needed only for a new family, pool model, position
model or fee kind.

## Typed columns and documents

**Typed columns** hold anything that integrity or speed depends on:

- ownership, keys and foreign keys;
- amounts, charged fees, caps, nonces and the ledger;
- the states of state machines;
- every column a list sorts or filters on.

**Documents** hold shapes that belong to a user, a protocol or a provider. A document has the type `types.doc`: an
object of at most 16 KB, validated by a zod schema in `contracts`, with a `schema_version` beside it. Examples:

| Owner of the shape | Documents |
| --- | --- |
| The user | Preferences (only what the user changed), alert conditions and delivery, automation triggers and actions, saved views |
| A maintainer | Reward programs and fee schedules, versioned by `effective_from` |
| A protocol | Pool parameters, pool state per family, position state per model, variant and chain traits |
| A provider | Token risk findings, metadata extras |
| Execution | An operation's request and error, the decoded call of each step |

## Public and agent-ready (ADR-0083)

- **Public names.** No internal id leaves the API. Each public object is resolved from names it already has:
  - a chain from its CAIP-2 id or slug;
  - a token from its chain and address;
  - a pool from the five parts of its link (chain, protocol, variant, deployment slug and key);
  - a position from its pool and reference.
- **Every figure has its state.** A missing figure is NULL, with its reason in `gaps`. Derived rows carry `as_of` and
  the block they were read at.
- **Grants.** `account.grants` holds whatever acts for a principal besides its session: an automation, a personal API
  key or an agent.
  - Each grant has scopes, and may also have a wallet, caps, a consent and a hashed secret. A grant may `transact` only
    with a wallet, both caps and a consent.
  - An operation records the grant that made it, and the audit log names it as the actor.
- **Idempotency.** `system.idempotency_keys` serves every write by any caller.
- **One vocabulary.** Operation kinds and statuses are those of the web contracts.

## What the screens read

| Screen | Tables |
| --- | --- |
| Orders tab (onchain) | `market.limit_orders` of the user's wallets, beside `execution.orders` |
| Discover list, facets, search | `market.pool_cards`, `market.pool_windows`, `market.directory_counts`, `asset.tokens` |
| Pool workstation | `pools`, `pool_state`, `pairs` with `account.pair_settings`, `pool_windows`, `pool_days`, `pool_depth`, candles with `candle_coverage` |
| Token page | `asset.tokens`, `market.pools` by `token0_id` or `token1_id`, candles in USD |
| Status panel | `network.heads`, `network.rpc_health`, `asset.prices` |
| Positions, portfolio, calendar | `portfolio.holdings` with `market.positions`, `market.position_values`, `market.position_days`, `portfolio.days`, `portfolio.replays` |
| Approvals, exports | `portfolio.approvals`, `account.data_requests` |
| Telegram app | The same tables through the api; `account.identities` (provider `telegram`) and `alert.deliveries` |
| Orders tab (FR-029) | `execution.orders` |
| Wallets | `portfolio.balances`, `execution.reservations` |
| Rewards | `reward.programs`, `reward.totals`, `reward.referrals`, `reward.claims`, `reward.leaderboard_entries` |
| Settings, inbox | `account.preferences`, `alert.notifications` |
| Copy trading: leaderboard, trader page, my copies | `social.trader_stats`, `social.trader_days`, `social.follows`, `execution.copy_subscriptions`, `execution.copy_actions` |

## Rules

- **Keys.**
  - Application records use UUIDv7.
  - Registry records use an identity number, with their natural key unique.
  - Events use their place on the chain.
- **Types.**
  - Amounts use `uint256` and `int256`.
  - Fee rates use `ppb`.
  - Addresses and hashes are length-checked bytes.
  - Prices and USD values are `numeric`.
  - A closed set is a check, not an enum.
- **Ownership.**
  - Every table of user data carries `principal_id`. A child references its parent by `(parent_id, principal_id)`.
  - Row-level security compares only the row's own columns with
    `nullif(current_setting('app.principal_id', true), '')::uuid`, in `USING` and `WITH CHECK`.
  - Onchain facts (`market.positions`) carry no principal. A user reaches them through `portfolio.holdings`.
- **Hypertables.**
  - Events, candles and daily rows are hypertables, and no foreign key points at one.
  - Candles are `candles_ltf` (lower timeframes: 1s to 30m, kept 7 days) and `candles_htf` (higher timeframes: 1h to
    1d, kept).
  - Chunk size follows rows per day: 1 day for events and sub-hour candles, 30 days for hourly candles, 180 days for
    daily rows. Measured: 500 hourly candles went from 21 chunks and 7.0 ms p50 to 2 chunks and 2.0 ms.
- **Writes.**
  - Append-only tables reject updates.
  - Rows are removed only by retention and the erasure function.
  - No foreign key cascades.
  - Configuration is versioned: a change is a new row.

## Security and performance

Audited in `invictus-research/2026-10-db-audit`. Its `roles.sql`, `security.sql` and `sec.sql` become the first
migrations and a CI check.

- **Roles (ADR-0037, ADR-0053).**
  - `migrator` owns every object.
  - `api`, `worker`, `indexer`, `admin` and `readonly` own nothing. None is a superuser or bypasses RLS, and each has
    its statement, lock and idle-transaction timeouts.
  - PUBLIC has no access to any schema or function.
- **Deny by default.**
  - A role reads or writes only what it is granted.
  - The api cannot delete user records, write market data or read the audit log.
  - The indexer reads no account data except `account.tracked_addresses`.
  - The worker cannot write configuration.
  - `readonly` cannot see user rows.
- **Row-level security** is on every table that carries `principal_id`, with:
  - an `api` policy on the session's principal;
  - a named `worker` policy for cross-account jobs;
  - named `admin` policies where maintainers act.

  Measured: as one user, 0 rows of anyone else in 43 tables; writes as another user refused.
- **Public projections** run as their owner and show only listed columns: `reward.leaderboard` and
  `social.published_wallets`.
- **The telegram app's queue.** The telegram app has no database access (CS-005). The api serves it the queue
  through `alert.pending_telegram` and `alert.ack_telegram` only. Both are SECURITY DEFINER with a fixed
  `search_path`, and they return the delivery and the encrypted chat id.
- **Append-only tables** refuse UPDATE and DELETE by trigger: the ledger, reward entries, the audit log, reorgs,
  conflicts, orientation changes, position ranges, screenings and checks.
- **Encrypted or hashed fields (ADR-0041):**
  - Telegram chat ids and a user's RPC URLs are encrypted;
  - invitation codes and API keys are stored as hashes.
- **Measured**, on 4.3 GB of synthetic data with RLS on and 8 clients: the 15 reads benchmarked (discover, search,
  pool, candles, positions, portfolio, inbox, ledger, orders, copy trading, telegram queue) take at most 2.0 ms at p50
  and 8.2 ms at p99. A write of an operation with its idempotency key takes 3.4 ms at p50.

| Schema | Holds | Written by |
| --- | --- | --- |
| `types` | `uint256`, `int256`, `address`, `bytes32`, `hash`, `bps`, `ppb`, `doc`, `payload` | — |
| `network` | Chains, explorers, blocks, heads, provider health, cursors, reorgs, day boundaries, upstream usage | indexer, worker |
| `dex` | Protocols, variants, deployments, contracts, hooks | migrate, indexer, admin (hook review) |
| `asset` | Tokens, groups, launchpads, metadata, anchors, tags, risks, lists, prices, fiat rates | indexer, worker, admin |
| `market` | Pairs, pools, incentives, state, depth, cards, windows, counts, positions with values, days and ranges, limit orders, events, candles | indexer, worker |
| `account` | Principals, identities, sessions, preferences, consents, wallets, grants, liquidity shapes, pair settings, endpoints, watchlist, views, access | api, admin |
| `portfolio` | Balances, transfers, approvals, holdings, ledger, replays, days | worker, indexer, api |
| `execution` | Operations, steps, attempts, nonces, reservations, fees, orders, automations, fee configuration | api, worker, admin |
| `alert` | Rules, notifications, deliveries | api, worker |
| `reward` | Programs, overrides, totals, entries, referrals, quests, claims, treasury, the points leaderboard | worker, api, admin |
| `social` | Traders who publish a track record, their wallets, stats, days, follows (copy trading, ADR-0176) | api, worker |
| `compliance` | Sanctioned addresses, screenings, suspensions | worker, api, admin |
| `admin` | Maintainers, passkeys, sessions | admin |
| `system` | Outbox, processed events, queue epoch, idempotency keys, webhooks, contract checks | every component |
| `audit` | The hash-chained log, IP addresses, erasures | api, admin, worker |

## network

<!-- diagram: erd-network -->
```mermaid
%% Schema network: the seven chains with finality, explorers, blocks, heads with gas, provider health, cursors, reorgs and upstream usage. ADR-0094, ADR-0095.
erDiagram
  chains ||--o{ blocks : "chain_no"
  chains ||--o{ checkpoints : "chain_no"
  chains ||--o{ day_blocks : "chain_no"
  chains ||--o{ event_conflicts : "chain_no"
  chains ||--o{ explorers : "chain_no"
  chains ||--o| heads : "chain_no"
  chains ||--o{ reorgs : "chain_no"
  chains ||--o{ rpc_health : "chain_no"
  chains |o--o{ rpc_usage : "chain_no"
  blocks {
    smallint chain_no PK, FK
    bigint block_number PK "EVM height or Solana slot"
    bytes32 block_hash
    bytes32 parent_hash
    timestamptz block_time
  }
  chains {
    smallint chain_no PK
    text caip2 UK
    text slug UK
    text vm
    text name
    smallint confirmations "what an operation waits for (FR-045)"
    integer reorg_window "blocks or slots kept rewindable"
    integer block_time_ms
    doc traits "l1 fee, pending logs, receipts by block, ..."
    bool enabled
    timestamptz created_at
  }
  checkpoints {
    smallint chain_no PK, FK
    text dataset PK
    text scope PK "'' for a chain, a pool account on Solana"
    bigint cursor_block
    hash cursor_hash
    bigint revision
    timestamptz updated_at
  }
  day_blocks {
    smallint chain_no PK, FK
    date day PK
    bigint block_number
  }
  event_conflicts {
    bigint conflict_id PK
    smallint chain_no FK
    text source
    bigint block_number
    integer tx_index
    integer event_index
    doc delivered
    timestamptz detected_at
  }
  explorers {
    smallint chain_no PK, FK
    text name PK
    smallint rank
    text tx_url "pattern with {hash}; only checked patterns are used"
    text address_url
    timestamptz checked_at
  }
  heads {
    smallint chain_no PK, FK
    bigint latest_block "Solana: processed, confirmed, finalized"
    bigint safe_block
    bigint finalized_block
    timestamptz latest_time
    uint256 gas_price "base fee plus tip; lamports per CU on Solana"
    numeric swap_gas_usd "an ordinary swap, for the status panel (FR-122)"
    timestamptz updated_at
  }
  reorgs {
    bigint reorg_id PK
    smallint chain_no FK
    bigint from_block
    integer depth
    bigint rows_removed
    timestamptz detected_at
  }
  rpc_health {
    smallint chain_no PK, FK
    text provider PK
    text name
    integer latency_ms "NULL when the last check failed"
    timestamptz checked_at
  }
  rpc_usage {
    timestamptz bucket_start
    smallint chain_no FK
    text provider
    text method
    text purpose
    bigint requests
    bigint errors
    bigint response_bytes
    bigint compute_units
  }
```

- On Solana, `block_number` is the slot, `tx_hash` the signature, and the heads hold processed, confirmed and finalized.
- The indexer follows the addresses in the view `account.tracked_addresses`: each address with its number of holders,
  and no principal. The indexer reads the view, never `account.wallets`.

## dex

<!-- diagram: erd-dex -->
```mermaid
%% Schema dex: protocols, variants by family, pool, position and fee model, deployments with their contracts by role, and hooks. ADR-0099, ADR-0100.
erDiagram
  deployments ||--o{ contracts : "deployment_id, vm"
  variants ||--o{ deployments : "variant_id"
  network_chains ||--o{ deployments : "chain_no, vm"
  deployments ||--o{ hooks : "deployment_id"
  protocols ||--o{ variants : "protocol_id"
  contracts {
    integer deployment_id PK, FK
    text role PK
    text vm FK
    address address
    bigint start_block "creation scans start here (ADR-0101)"
    bytes32 expected_codehash
    timestamptz checked_at
  }
  deployments {
    integer deployment_id PK
    smallint chain_no FK
    text vm FK
    smallint variant_id FK
    text slug
    text official_source
    text status
  }
  hooks {
    bigint hook_id PK
    integer deployment_id FK
    address address
    integer permissions "v4: low bits of the address; Infinity: bitmap in parameters"
    bool returns_delta "valued by simulation when true (research §10)"
    text review
    doc findings
    timestamptz reviewed_at
  }
  protocols {
    smallint protocol_id PK
    text slug UK
    text name
    text website
  }
  variants {
    smallint variant_id PK
    smallint protocol_id FK
    text slug
    text vm
    text family
    text pool_model
    text position_model
    text fee_kind "the variant's default"
    text fees_accrue
    bool has_hooks
    doc traits "price format, bin id origin, event source, quirks"
    timestamptz proven_at "positions proven exact on a chain (ADR-0102)"
  }
```

- A deployment is one variant on one chain; its contracts are listed by role.
- Whether an action can be offered is decided per deployment (`execution.action_flags`, ADR-0118).

## asset

<!-- diagram: erd-asset -->
```mermaid
%% Schema asset: tokens per chain with their wrapped or interface equivalent, groups, launchpads, metadata per declarer, anchors, risks, lists and prices. ADR-0104, ADR-0105.
erDiagram
  tokens ||--o| anchors : "token_id"
  tokens ||--o{ list_entries : "token_id"
  tokens ||--o{ metadata : "token_id"
  tokens ||--o| prices : "token_id"
  tokens ||--o{ risks : "token_id"
  tokens ||--o{ tags : "token_id"
  network_chains ||--o{ tokens : "chain_no, vm"
  tokens |o--o{ tokens : "equivalent_id, chain_no"
  launchpads |o--o{ tokens : "launchpad_id"
  groups |o--o{ tokens : "group_id"
  anchors {
    bigint token_id PK, FK
    text tier
    smallint rank
    integer registry_version
  }
  fiat_rates {
    text currency PK
    numeric usd_rate
    timestamptz observed_at
  }
  groups {
    smallint group_id PK
    text slug UK "usdc, eth, sol"
    text name
    text class
    text peg
  }
  launchpads {
    smallint launchpad_id PK
    text slug UK
    text name
    text website
    text logo_url
  }
  list_entries {
    text list PK
    bigint token_id PK, FK
    timestamptz added_at
    timestamptz removed_at
  }
  metadata {
    bigint token_id PK, FK
    text source PK "onchain, issuer, list:<name>, coingecko, ..."
    text symbol
    text name
    text logo_url
    doc extra "links, socials, description: untrusted text"
    timestamptz fetched_at
  }
  prices {
    bigint token_id PK, FK
    numeric price_usd "NULL when unavailable"
    text state
    text reason
    doc routes "the reference routes behind the median"
    numeric circulating_supply
    numeric total_supply
    text supply_source
    bigint block_number
    timestamptz observed_at
    bigint revision
  }
  risks {
    bigint token_id PK, FK
    text source PK "simulation, goplus, rugcheck, ..."
    text verdict "what execution reads"
    bps buy_tax_bps
    bps sell_tax_bps
    doc findings "per checker: authorities, holders, proxy, ..."
    timestamptz checked_at
  }
  tags {
    bigint token_id PK, FK
    text tag PK
    text source
  }
  tokens {
    bigint token_id PK
    smallint chain_no FK
    text vm FK
    text standard
    address address "NULL only for the native coin"
    smallint decimals "per token and chain: USDC is 6 on Base, 18 on BSC"
    text symbol "resolved from asset.metadata by precedence"
    text name
    text logo_url
    smallint group_id FK
    text issuance
    bigint equivalent_id FK "1:1 by wrapping or interface: WETH to ETH, Arc USDC to native"
    text equivalence
    smallint launchpad_id FK
    text trust_tier
    text tier_reason
    text fee_category "swap fee category, ADR-0186"
    timestamptz fee_category_at
    doc traits "Token-2022 extensions, transfer fee schedule, ui multiplier"
    bigint created_block
    timestamptz created_on_chain_at "token age (FR-002)"
    timestamptz created_at
  }
```

- `symbol`, `name` and `logo_url` on a token are resolved from `metadata` by source precedence. Search uses them. The
  sources stay in `metadata` with who declared them (FR-008).
- `traits` holds Token-2022 extensions, transfer fee schedules and Robinhood's UI multiplier.
- `anchors` is the orientation registry: tier and rank per token, versioned.

## market

<!-- diagram: erd-market -->
```mermaid
%% Schema market: pairs, pools of every family, incentives, state, depth, list cards and windows, onchain positions; swaps, position events and candles are hypertables. ADR-0097, ADR-0101, ADR-0102.
erDiagram
  pools ||--o{ candle_coverage : "pool_id"
  pools ||--o{ candles_htf : "pool_id"
  pools ||--o{ candles_ltf : "pool_id"
  network_chains |o--o{ directory_counts : "chain_no"
  pools ||--o{ incentives : "pool_id"
  asset_tokens |o--o{ incentives : "reward_token_id"
  limit_orders ||--o{ limit_order_levels : "limit_order_id"
  asset_tokens ||--o{ limit_orders : "buy_token_id, chain_no"
  asset_tokens ||--o{ limit_orders : "sell_token_id, chain_no"
  pools ||--o{ limit_orders : "pool_id, chain_no, variant_id"
  pairs ||--o{ orientation_changes : "pair_id"
  asset_tokens ||--o{ pairs : "token_b_id, chain_no"
  asset_tokens ||--o{ pairs : "token_a_id, chain_no"
  pools ||--o| pool_cards : "pool_id"
  pools ||--o{ pool_days : "pool_id"
  pools ||--o| pool_depth : "pool_id"
  pools ||--o| pool_state : "pool_id"
  pools ||--o{ pool_windows : "pool_id"
  pairs ||--o{ pools : "pair_id"
  asset_tokens ||--o{ pools : "token1_id, chain_no"
  asset_tokens ||--o{ pools : "token0_id, chain_no"
  dex_variants ||--o{ pools : "variant_id, family, pool_model"
  dex_deployments ||--o{ pools : "deployment_id, chain_no, variant_id"
  dex_hooks |o--o{ pools : "hook_id"
  positions ||--o{ position_bins : "position_id"
  positions ||--o{ position_days : "position_id"
  pools |o--o{ position_events : "pool_id"
  dex_deployments ||--o{ position_events : "deployment_id"
  positions ||--o{ position_ranges : "position_id"
  positions ||--o| position_values : "position_id"
  pools ||--o{ positions : "pool_id, chain_no, variant_id"
  incentives |o--o{ positions : "incentive_id"
  dex_variants ||--o{ positions : "variant_id, position_model"
  pools ||--o{ swaps : "pool_id"
  candle_coverage {
    bigint pool_id PK, FK
    text resolution PK
    timestamptz starts_at PK
    timestamptz ends_at
    text basis
  }
  candles_htf {
    bigint pool_id PK, FK
    text resolution PK
    timestamptz bucket PK
    text basis
    text coverage
    numeric open
    numeric high
    numeric low
    numeric close
    uint256 volume0
    uint256 volume1
    numeric volume_usd
    numeric token0_usd_o "each swap valued in USD at its own moment"
    numeric token0_usd_h
    numeric token0_usd_l
    numeric token0_usd_c
    numeric token1_usd_o "so either side can be the base"
    numeric token1_usd_h
    numeric token1_usd_l
    numeric token1_usd_c
    text usd_coverage "swaps whose quote had a fresh USD price"
    integer trades
  }
  candles_ltf {
    bigint pool_id PK, FK
    text resolution PK
    timestamptz bucket PK
    text basis
    text coverage
    numeric open "token1 per token0, decimal-adjusted"
    numeric high
    numeric low
    numeric close
    uint256 volume0
    uint256 volume1
    numeric volume_usd
    numeric token0_usd_o "each swap valued in USD at its own moment"
    numeric token0_usd_h
    numeric token0_usd_l
    numeric token0_usd_c
    numeric token1_usd_o "so either side can be the base"
    numeric token1_usd_h
    numeric token1_usd_l
    numeric token1_usd_c
    text usd_coverage "swaps whose quote had a fresh USD price"
    integer trades "a bucket with no trade has no row"
  }
  directory_counts {
    smallint chain_no FK "NULL for all chains (FR-004)"
    text tab
    integer total
    doc facets "per protocol, variant, launchpad and tag: how many pools"
    timestamptz as_of
  }
  incentives {
    bigint incentive_id PK
    bigint pool_id FK
    text kind
    bytea incentive_ref "gauge address, farm pool id, reward account"
    bigint reward_token_id FK
    bool takes_fees "staked Slipstream earns no trading fees (research §4)"
    timestamptz active_from
    timestamptz active_until
  }
  limit_order_levels {
    bigint limit_order_id PK, FK
    integer level PK
    uint256 amount "placed at this level, in the sell token"
    uint256 unfilled
  }
  limit_orders {
    bigint limit_order_id PK
    smallint chain_no FK
    smallint variant_id FK
    bigint pool_id FK
    bytea order_ref "order account, hook order id, or NFT id"
    address owner
    bigint sell_token_id FK
    bigint buy_token_id FK
    uint256 amount_placed "what was put in, in the sell token"
    uint256 amount_unfilled "still waiting, in the sell token: counted in the portfolio"
    uint256 amount_filled_out "received in the buy token, claimed or not"
    uint256 amount_claimed
    integer level_lower "the bins or ticks it rests on"
    integer level_upper
    text status
    doc state
    bigint opened_block
    timestamptz opened_at
    bigint closed_block
    timestamptz closed_at
    bigint block_number
    bigint revision
  }
  orientation_changes {
    bigint id PK
    bigint pair_id FK
    bigint old_quote_id
    bigint new_quote_id
    integer registry_version
    timestamptz changed_at
  }
  pairs {
    bigint pair_id PK
    smallint chain_no FK
    bigint token_a_id FK
    bigint token_b_id FK
    bigint quote_token_id "locked once; changed only through orientation_changes"
    text reason
    text confidence
    integer registry_version
    timestamptz decided_at
  }
  pool_cards {
    bigint pool_id PK, FK
    smallint chain_no
    smallint protocol_id
    smallint variant_id
    bigint base_token_id
    bigint quote_token_id
    ppb fee_ppb
    integer spacing "tick spacing or bin step"
    smallint launchpad_id
    bool has_hook
    text_array tags
    timestamptz pool_created_at
    timestamptz token_created_at
    numeric price_usd "NULL is unavailable, with its reason in gaps"
    numeric market_cap_usd
    numeric fdv_usd
    numeric circulating_pct
    numeric tvl_usd
    numeric volume_1h_usd
    numeric fee_apr_1d
    text liquidity
    timestamptz trading_starts_at "a pool not yet open is listed, never offered for deposit"
    doc gaps "field: reason, for every NULL figure"
    doc sources "field: provider and observed time, for figures not read from the chain (ADR-0177)"
    timestamptz as_of
  }
  pool_days {
    bigint pool_id PK, FK
    timestamptz day PK
    numeric tvl_usd
    numeric volume_usd
    numeric fees_usd
    numeric fee_apr
    numeric volatility_pct "realized, from hourly prices (FR-026)"
    numeric active_tvl_usd
    numeric in_range_share "for range estimates (FR-027)"
  }
  pool_depth {
    bigint pool_id PK, FK
    text grid
    bigint block_number
    jsonb points
    bigint revision
  }
  pool_state {
    bigint pool_id PK, FK
    bigint block_number
    timestamptz block_time
    uint256 reserve0 "every family: what the pool holds"
    uint256 reserve1
    uint256 sqrt_price "as the protocol stores it; Q format in the variant's traits"
    integer tick
    uint256 liquidity
    integer active_bin_id
    ppb fee_ppb "the fee now, for every fee kind"
    doc extra "per family: fee growth, kLast, volatility accumulator, ..."
    bigint revision
  }
  pool_windows {
    bigint pool_id PK, FK
    text timeframe PK
    smallint chain_no "copied for filtering without a join"
    numeric price_change_pct
    numeric volume_usd "this window and the one before it"
    numeric volume_prev_usd
    numeric fees_usd
    numeric fees_prev_usd
    numeric tvl_usd
    numeric tvl_prev_usd
    numeric fee_apr
    numeric fee_apr_prev
    integer swaps
    integer buys
    numeric net_flow_usd
    integer traders_low "distinct traders are a range (ADR-0103)"
    integer traders_high
    numeric volatility_pct "spread of the price over the window (FR-003, FR-026)"
    numeric active_tvl_usd "liquidity within 2% of the price"
    numeric trending_score "the Trending tab's order (FR-002)"
    numeric[] trend
    doc gaps
    doc sources
    bigint block_number
    timestamptz as_of
  }
  pools {
    bigint pool_id PK
    smallint chain_no FK
    smallint variant_id FK
    text family FK "copied from the variant through the FK below"
    text pool_model FK
    integer deployment_id FK
    bytea pool_ref "contract address, singleton pool id, or account"
    bigint pair_id FK
    bigint token0_id FK "the protocol's own order; native is the native token"
    bigint token1_id FK
    text fee_kind
    ppb fee_ppb "fixed fee, or the base of the others; current fee is in pool_state"
    integer tick_spacing
    integer bin_step "basis points"
    bigint hook_id FK
    doc params "per variant: stable curve, fee split, fee scheduler, ..."
    bigint created_block
    timestamptz created_on_chain_at "pool age (FR-002)"
    timestamptz trading_starts_at "activation by time (Meteora, launch pools); NULL when open from creati"
    bigint trading_starts_block "activation by block or slot"
    text status
    text status_reason
    timestamptz created_at
  }
  position_bins {
    bigint position_id PK, FK
    integer bin_id PK
    uint256 shares
  }
  position_days {
    bigint position_id PK, FK
    timestamptz day PK
    bigint block_number
    uint256 amount0
    uint256 amount1
    uint256 fees0
    uint256 fees1
    numeric value_usd
    numeric fees_usd
    numeric in_range_share "of the day, from the pool's prices and the position's ranges"
  }
  position_events {
    smallint chain_no PK
    timestamptz block_time PK
    bytes32 block_hash PK
    hash tx_hash PK "the signature on Solana"
    integer event_ordinal PK "within its transaction (ADR-0184)"
    smallint seq PK "one row per bin of a bin event"
    bigint block_number
    integer tx_index "order in the block, as read"
    integer event_index "order in the block, as read"
    bigint pool_id FK "learnt after the first transfer when unknown"
    integer deployment_id FK
    bytea position_ref
    text kind
    integer range_lower
    integer range_upper
    integer bin_id
    int256 liquidity_delta
    uint256 amount0
    uint256 amount1
    address from_owner
    address to_owner
    smallint decoder_rev
  }
  position_ranges {
    bigint position_id PK, FK
    bigint from_block PK
    integer range_lower "ticks or bin ids; NULL across every price"
    integer range_upper
    text cause
    timestamptz at
  }
  position_values {
    bigint position_id PK, FK
    bigint block_number
    uint256 amount0 "what a withdrawal would pay now"
    uint256 amount1
    uint256 fees0 "uncollected; NULL where fees accrue in reserves or bins"
    uint256 fees1
    doc rewards "per reward token: earned and unclaimed"
    numeric value_usd
    numeric fees_usd
    text value_state
    text method "simulation for hooks that return a delta"
    bool in_range "NULL across every price"
    doc gaps
    timestamptz as_of
    bigint revision
  }
  positions {
    bigint position_id PK
    smallint chain_no FK
    smallint variant_id FK
    text position_model FK "copied from the variant through the FK below"
    bigint pool_id FK
    bytea position_ref
    address owner "who it belongs to, also while it is staked"
    address operator "another address allowed to move its liquidity: a risk shown to the use"
    timestamptz locked_until_at "no withdrawal before this time or block (Meteora lock point, DAMM v2 l"
    bigint locked_until_block
    text custody
    bigint incentive_id FK
    integer range_lower "ticks or bin ids; NULL across every price"
    integer range_upper
    uint256 liquidity "liquidity, or LP tokens held; NULL for bin shares"
    doc state "per model: fee checkpoints, locked and vested parts, ..."
    text status
    bigint opened_block
    timestamptz opened_at
    bigint closed_block
    timestamptz closed_at
    bigint block_number "state as of this block"
    bigint revision
  }
  swaps {
    smallint chain_no PK
    timestamptz block_time PK
    bytes32 block_hash PK
    hash tx_hash PK "the signature on Solana"
    integer event_ordinal PK "within its transaction (ADR-0184)"
    bigint block_number
    integer tx_index "order in the block, as read"
    integer event_index "order in the block, as read"
    bigint pool_id FK
    int256 amount0 "signed from the pool's view"
    int256 amount1
    uint256 sqrt_price "after the swap: tick and ranged"
    integer tick
    uint256 liquidity
    integer active_bin_id
    uint256 reserve0
    uint256 reserve1
    ppb fee_ppb "when the event carries it (v4, Infinity, Meteora)"
    address sender "counts traders; never sent to a client"
    smallint decoder_rev
  }
```

- `pool_cards` and `pool_windows` are read models. They are rebuilt from pools, state and swaps, and they are typed so
  that every sort of the list has an index.
- Candles are in the quote token, and carry the USD OHLC of token0 and token1. The tail values each swap with the
  quote's USD price at that swap's place in the chain (ADR-0105) and aggregates it in the same pass (ADR-0097).
  - `usd_coverage` is `complete`, `partial` (some swaps had no fresh quote price) or `none`, and then the USD fields
    are empty.
  - Candles of 5, 15 and 30 seconds are built from 1-second candles, and 4-hour candles from hourly ones; both ways are
    exact, because a high is a maximum and a low a minimum.
  - No weekly candle is stored (ADR-0097).
- `position_values` is the latest valuation, refreshed with its pool's events (ADR-0180). `position_days` is one snapshot
  per day-boundary block (ADR-0098); its `in_range_share` gives time in range.
- `directory_counts` holds the totals and facet counts of the list per chain and tab, so a request never counts pools.
- A limit order is counted in the portfolio by its unfilled amount and its unclaimed filled amount, so funds that
  rest in a pool never drop out of the user's value.
- `positions` holds onchain facts for the addresses that are followed. A position's reference depends on its model: an
  NFT id or mint, a position account, or the owner for LP tokens and bin shares.
- Swaps and position events are kept 30 days; candles are kept as ADR-0097 says. A bucket inside `candle_coverage`
  without a row had no trade. A bucket outside it is missing.

## account

<!-- diagram: erd-account -->
```mermaid
%% Schema account: principals, identities, sessions, wallets, preferences, grants for automations, API keys and agents, and the access gate. ADR-0037, ADR-0083, ADR-0173.
erDiagram
  admin_maintainers ||--o{ access_rules : "created_by"
  principals ||--o{ consents : "principal_id"
  principals ||--o{ shares : "principal_id"
  principals ||--o{ data_requests : "principal_id"
  principals ||--o{ grants : "principal_id"
  wallets |o--o{ grants : "wallet_id, principal_id, wallet_kind"
  consents |o--o{ grants : "consent_id, principal_id"
  principals ||--o{ identities : "principal_id"
  admin_maintainers ||--o{ invitations : "created_by"
  principals |o--o{ invitations : "used_by"
  principals ||--o{ liquidity_shapes : "principal_id"
  principals ||--o{ pair_settings : "principal_id"
  market_pairs ||--o{ pair_settings : "pair_id"
  principals ||--o| preferences : "principal_id"
  network_chains ||--o{ rpc_endpoints : "chain_no"
  principals ||--o{ rpc_endpoints : "principal_id"
  principals ||--o{ saved_views : "principal_id"
  principals ||--o{ sessions : "principal_id"
  principals ||--o{ wallets : "principal_id"
  principals ||--o{ watchlist : "principal_id"
  market_pools ||--o{ watchlist : "pool_id"
  access_rules {
    uuid id PK
    text effect
    text subject_kind
    text subject
    text reason
    uuid created_by FK
    timestamptz created_at
    timestamptz revoked_at
  }
  shares {
    uuid id PK "the public link carries it"
    uuid principal_id FK
    text kind "position, period, portfolio, calendar"
    text subject "position id or period"
    bool hide_amounts "percentages only"
    doc card "figures frozen when shared; no address, account id or email"
    timestamptz created_at
    timestamptz revoked_at
  }
  consents {
    uuid id PK
    uuid principal_id FK
    text kind
    text text_version
    timestamptz given_at
    timestamptz withdrawn_at
  }
  data_requests {
    uuid id PK
    uuid principal_id FK
    text kind
    text status
    doc params "period, wallets, format"
    text file_key "in object storage; also sent as a Telegram file"
    integer rows "ADR-0072: 100,000 rows an export, 5 exports a day"
    timestamptz requested_at
    timestamptz verified_at
    timestamptz done_at
    timestamptz expires_at "the file is deleted then"
  }
  grants {
    uuid id PK
    uuid principal_id FK
    text kind
    text name
    text_array scopes "read, alerts.write, prepare, transact, ..."
    uuid wallet_id FK "the wallet a transacting grant signs with"
    text wallet_kind FK "copied from the wallet: a signer acts on embedded wallets only (ADR-01"
    numeric cap_per_tx_usd
    numeric cap_per_day_usd
    doc policy "as approved: pools, actions, the signer's policy id"
    uuid consent_id FK
    bytea secret_hash UK "api keys only; the key itself is shown once"
    timestamptz expires_at
    timestamptz last_used_at
    timestamptz created_at
    timestamptz revoked_at
  }
  identities {
    uuid id PK
    uuid principal_id FK
    text provider
    text subject "Privy's id of the linked account; for Telegram an HMAC of the user id"
    bytea chat_id_encrypted "Telegram chat id, AES-256-GCM with the field key (ADR-0041)"
    timestamptz linked_at
    timestamptz unlinked_at
  }
  invitations {
    bytea code_hash PK "only compared, so stored as a hash (ADR-0041)"
    uuid created_by FK
    timestamptz expires_at
    uuid used_by FK, UK
    timestamptz used_at
    timestamptz revoked_at
  }
  liquidity_shapes {
    uuid id PK
    uuid principal_id FK
    text name
    text unit "bins of a bin pool, tick spacings, or price percent"
    numeric step "width of one point in the unit: 1 bin, 1 spacing, 0.5 percent"
    integer[] offsets "from the active price, in steps"
    smallint[] weights_x "relative weight per point, base token"
    smallint[] weights_y "relative weight per point, quote token"
    timestamptz created_at
    bigint revision
  }
  pair_settings {
    uuid principal_id PK, FK
    bigint pair_id PK, FK
    bool inverted
    timestamptz updated_at
  }
  preferences {
    uuid principal_id PK, FK
    doc data "only what the user changed; defaults live in contracts"
    smallint schema_version
    bigint revision "optimistic locking (ADR-0056)"
    timestamptz updated_at
  }
  principals {
    uuid id PK
    text privy_user_id UK "NULL after erasure"
    text handle UK
    text public_id UK
    text status
    bool leaderboard_opt_out
    timestamptz created_at
    timestamptz closed_at
    timestamptz erased_at
  }
  rpc_endpoints {
    uuid id PK
    uuid principal_id FK
    smallint chain_no FK
    bytea url_encrypted "AES-256-GCM with the field key"
    timestamptz removed_at
  }
  saved_views {
    uuid id PK
    uuid principal_id FK
    text name
    doc definition "filters, sort, columns: the list query's own shape"
    smallint schema_version
    bigint revision
  }
  sessions {
    uuid id PK
    uuid principal_id FK
    text privy_session_id UK
    text device
    timestamptz created_at
    timestamptz last_active_at
    timestamptz revoked_at
  }
  wallets {
    uuid id PK
    uuid principal_id FK
    text vm
    address address
    text kind
    text label
    timestamptz created_at
    timestamptz removed_at
  }
  watchlist {
    uuid principal_id PK, FK
    bigint pool_id PK, FK
    timestamptz added_at
  }
```

- `preferences` stores only what the user changed. A setting added in code needs no migration. The account-wide alert
  switches (out of range, near edge, fees ready, transactions) are preferences.
- A wallet of kind `watch` is followed but never signs (FR-073).
- `pair_settings` keeps a pair's inversion per user (ADR-0129).
- `shares` freezes a card's figures when the user shares it (FR-104, ADR-0140): the public page and its preview image
  read only that row, by its id, through `GET /v1/shares/{id}`; a revoked share answers gone. Shares are never listed.
- `data_requests` covers personal data exports, erasure and CSV exports. Each export has a file in object storage, at
  most 100,000 rows and an expiry (ADR-0072). The telegram app sends that file as a delivery.
- A liquidity shape is relative to the active price, so it applies to any pool of its unit:
  - a bin shape to any bin pool;
  - a tick shape to any tick pool, as one position per range where the protocol needs that;
  - a percent shape to every family.

  Its points are typed arrays: 1,400 points take about 8.5 KB.

## portfolio

<!-- diagram: erd-portfolio -->
```mermaid
%% Schema portfolio: balances, transfers, holdings of onchain positions, the ledger, replays and daily results. ADR-0098, ADR-0146.
erDiagram
  account_wallets ||--o{ approvals : "wallet_id, principal_id"
  asset_tokens ||--o{ approvals : "token_id"
  asset_tokens ||--o{ balances : "token_id"
  account_wallets ||--o{ balances : "wallet_id, principal_id"
  account_principals ||--o{ days : "principal_id"
  account_wallets ||--o{ holdings : "wallet_id, principal_id"
  market_positions ||--o{ holdings : "position_id"
  ledger |o--o{ ledger : "corrects_id"
  holdings ||--o{ ledger : "holding_id, principal_id"
  asset_tokens ||--o{ ledger : "token_id"
  holdings ||--o{ replays : "holding_id, principal_id"
  asset_tokens ||--o{ transfers : "token_id"
  account_wallets ||--o{ transfers : "wallet_id, principal_id"
  approvals {
    uuid wallet_id PK, FK
    bigint token_id PK, FK
    address spender PK "router, Permit2, position manager; delegate on Solana"
    uuid principal_id FK
    text standard PK
    uint256 amount "0 once revoked; the row stays as the record"
    timestamptz expires_at "Permit2 allowances expire"
    bigint block_number
    timestamptz observed_at
  }
  balances {
    uuid wallet_id PK, FK
    bigint token_id PK, FK
    uuid principal_id FK
    uint256 amount
    bigint block_number
    timestamptz observed_at
  }
  days {
    uuid principal_id PK, FK
    date day PK
    numeric net_worth_usd
    numeric realized_usd
    numeric profit_usd
    numeric loss_usd
    numeric fees_usd
    numeric volume_usd
    integer closed
    integer wins
    bool partial
  }
  holdings {
    uuid id PK
    uuid principal_id FK
    uuid wallet_id FK
    bigint position_id FK "the same position across a move between own wallets"
    text status
    timestamptz opened_at
    timestamptz closed_at
    numeric capital_usd "results, from the ledger; NULL until valued"
    numeric exit_usd
    numeric fees_usd
    numeric rewards_usd
    numeric gas_usd
    numeric realized_usd
    numeric net_usd
    bool partial "an amount could not be valued in full"
    bigint revision
  }
  ledger {
    uuid id PK
    uuid principal_id FK
    uuid holding_id FK
    uuid operation_id "NULL when the action was taken elsewhere"
    text kind
    bigint token_id FK "one row per token moved"
    int256 amount "positive into the position, negative out of it"
    numeric usd_value "at its block (ADR-0098)"
    text value_state
    smallint chain_no
    bigint block_number
    hash tx_hash
    integer event_index
    timestamptz at
    uuid corrects_id FK
    text note
  }
  replays {
    uuid holding_id PK, FK
    uuid principal_id FK
    numeric[] prices
    smallint lead
  }
  transfers {
    uuid id PK
    uuid principal_id FK
    uuid wallet_id FK
    bigint token_id FK
    text direction
    uint256 amount
    address counterparty
    smallint chain_no
    bigint block_number
    hash tx_hash
    integer event_index
    timestamptz at
  }
```

- `approvals` lists what may spend each wallet's tokens: ERC-20 allowances, Permit2 allowances with their expiry, and SPL
  delegates. A revoked approval stays, with amount 0 (FR-049, ADR-0112).
- A holding is a principal's time with one position. A position moved between the principal's own wallets keeps its
  holding. A position sold or sent to someone else closes it.
- A closed holding carries its result (capital, exit, fees, rewards, gas, net), from the ledger. The portfolio pages
  group these results by token, pair, pool or position.

## execution

<!-- diagram: erd-execution -->
```mermaid
%% Schema execution: operations with the grant that made them, steps, attempts, nonces, reservations, fees, automations; fee schedules versioned. ADR-0114, ADR-0117, ADR-0142, ADR-0167.
erDiagram
  dex_deployments ||--o{ action_flags : "deployment_id"
  admin_maintainers ||--o{ action_flags : "set_by"
  steps ||--o{ attempts : "step_id, principal_id"
  attempts |o--o{ attempts : "replaces_id"
  account_grants ||--o{ automations : "grant_id, principal_id"
  portfolio_holdings |o--o{ automations : "holding_id, principal_id"
  copy_subscriptions ||--o{ copy_actions : "subscription_id, principal_id"
  portfolio_holdings |o--o{ copy_actions : "follower_holding_id, principal_id"
  operations |o--o{ copy_actions : "operation_id, principal_id"
  market_positions ||--o{ copy_actions : "leader_position_id"
  account_wallets ||--o{ copy_subscriptions : "wallet_id, principal_id"
  social_traders ||--o{ copy_subscriptions : "trader_id"
  account_consents ||--o{ copy_subscriptions : "consent_id, principal_id"
  account_grants |o--o{ copy_subscriptions : "grant_id, principal_id"
  network_chains ||--o{ fee_addresses : "chain_no"
  admin_maintainers ||--o{ fee_addresses : "set_by"
  asset_tokens ||--o{ fee_charges : "token_id"
  operations ||--o{ fee_charges : "operation_id, principal_id"
  admin_maintainers ||--o{ fee_exemptions : "set_by"
  account_principals ||--o{ fee_exemptions : "principal_id"
  admin_maintainers ||--o{ fee_schedules : "set_by"
  account_wallets ||--o{ nonces : "wallet_id, principal_id"
  account_wallets ||--o{ operations : "wallet_id, principal_id"
  account_grants |o--o{ operations : "grant_id, principal_id"
  network_chains |o--o{ operations : "chain_no"
  portfolio_holdings |o--o{ orders : "holding_id, principal_id"
  account_grants |o--o{ orders : "grant_id, principal_id"
  market_pools ||--o{ orders : "pool_id"
  asset_tokens |o--o{ orders : "amount_token_id"
  account_wallets ||--o{ orders : "wallet_id, principal_id"
  operations |o--o{ orders : "operation_id, principal_id"
  operations ||--o{ reservations : "operation_id, principal_id"
  account_wallets ||--o{ reservations : "wallet_id, principal_id"
  asset_tokens ||--o{ reservations : "token_id"
  operations ||--o{ steps : "operation_id, principal_id"
  action_flags {
    integer deployment_id PK, FK
    text action PK
    bool enabled
    text evidence "the recorded full cycle"
    uuid set_by FK
    timestamptz set_at
  }
  attempts {
    uuid id PK
    uuid principal_id FK
    uuid step_id FK
    smallint chain_no
    bigint nonce "NULL on Solana"
    bigint valid_until "Solana lastValidBlockHeight"
    bytea signed_bytes "stored before the first broadcast"
    hash tx_hash
    bool private "sent through a private path (FR-051)"
    text outcome
    bigint included_block
    uuid replaces_id FK
    timestamptz first_sent_at
  }
  automations {
    uuid id PK
    uuid principal_id FK
    uuid grant_id FK "holds the wallet, the caps and the consent"
    uuid holding_id FK "the position it looks after, when it has one"
    text kind
    doc trigger "when: out of range for n minutes, price level, schedule"
    doc action "what: new width, exit asset, slippage"
    smallint schema_version
    timestamptz enabled_at
    timestamptz disabled_at
    bigint revision
  }
  copy_actions {
    uuid id PK
    uuid principal_id FK
    uuid subscription_id FK
    bigint leader_position_id FK
    smallint chain_no "the trader's event, by value (no FK into a hypertable)"
    bigint block_number
    integer tx_index
    integer event_index
    text action
    text decision
    text reason "price_moved, cap_reached, filtered, not_proven, token_check, copy_of_c"
    uuid follower_holding_id FK "the follower's copy of the trader's position"
    uuid operation_id FK
    timestamptz created_at
  }
  copy_subscriptions {
    uuid id PK
    uuid principal_id FK "the follower"
    uuid trader_id FK
    uuid wallet_id FK
    text mode
    uuid grant_id FK "auto: may transact with the wallet, with caps"
    text sizing "of the trader's deposit, or a set amount"
    numeric sizing_value
    numeric max_position_usd
    numeric max_total_usd
    text on_close "close when the trader closes, or keep"
    doc filters "chains, protocols, least pool liquidity, tokens to skip"
    doc execution "slippage, largest price move since the trader acted"
    smallint schema_version
    text status
    text status_reason
    uuid consent_id FK "copy-trading risk notice"
    timestamptz started_at
    timestamptz stopped_at
    bigint revision
  }
  fee_addresses {
    smallint chain_no PK, FK
    timestamptz effective_from PK
    address address
    uuid set_by FK
  }
  fee_charges {
    uuid id PK
    uuid principal_id FK
    uuid operation_id FK
    text fee_kind
    bigint token_id FK
    uint256 amount
    numeric usd_value
    bps rate_bps "the rate applied, copied from the schedule"
    timestamptz schedule_from "which fee schedule it came from"
    text route
    text category "pegged, high, mid, low, micro or fresh; frozen at review (ADR-0186)"
    text provider
    bps provider_fee_bps "the provider's own fee, inside the rate"
    bps asked_bps "what INVICTUS asked the provider for: rate minus provider fee"
    text collection "integrator, batched_transfer, fee_step or automation"
    hash tx_hash
    timestamptz charged_at "NULL until its step is confirmed"
    timestamptz declined_at "a linked wallet declined the fee step"
  }
  fee_exemptions {
    uuid id PK
    uuid principal_id FK
    text fee_kind
    timestamptz valid_from
    timestamptz valid_to
    uuid set_by FK
  }
  fee_schedules {
    timestamptz effective_from PK
    doc data
    smallint schema_version
    uuid set_by FK
  }
  nonces {
    uuid wallet_id PK, FK
    smallint chain_no PK
    uuid principal_id FK
    bigint next_nonce
  }
  operations {
    uuid id PK
    uuid principal_id FK
    uuid wallet_id FK
    uuid grant_id FK "NULL when the user did it in a session"
    text kind
    smallint chain_no FK "NULL for an operation with no transaction"
    text status
    text summary
    payload request "the input as asked: subjects, amounts, range, distribution"
    payload review "the review as confirmed (FR-040)"
    doc error "code and message when failed or dropped"
    timestamptz created_at
    timestamptz confirmed_at
    timestamptz finished_at
  }
  orders {
    uuid id PK
    uuid principal_id FK
    uuid wallet_id FK
    text kind
    text mode "auto through a grant; confirm asks the user to sign"
    uuid grant_id FK
    uuid holding_id FK "the position a take profit or stop loss closes"
    bigint pool_id FK "whose price is watched"
    numeric trigger_price "typed: read on every price change of the pool"
    text direction
    text price_basis "base in quote, or base in USD"
    bps fraction_bps "how much of the position is closed"
    uint256 amount "what a limit_open puts in"
    bigint amount_token_id FK
    doc condition "held for n blocks, short TWAP, PnL percent"
    doc action "exit asset, slippage, the range of a limit_open"
    smallint schema_version
    uuid oco_group "a take profit and a stop loss of one position: one fill cancels the re"
    text status
    text status_reason "position_closed, grant_revoked, oco_filled, slippage, ..."
    uuid operation_id FK "the operation made when it triggered"
    timestamptz expires_at "never after its grant's; claimed only before it"
    timestamptz created_at
    timestamptz triggered_at
    timestamptz finished_at
    bigint revision
  }
  reservations {
    uuid id PK
    uuid principal_id FK
    uuid operation_id FK
    uuid wallet_id FK
    bigint token_id FK
    uint256 amount
    timestamptz released_at
  }
  steps {
    uuid id PK
    uuid principal_id FK
    uuid operation_id FK
    smallint seq
    smallint chain_no
    text kind
    text status
    payload call "decoded: target, function, arguments, value"
  }
```

- `grant_id` is NULL when the user acted in a session. An automation always acts through its grant, within the grant's
  caps.
- A fee charge records the rate it applied and the schedule that rate came from.
- A copy subscription copies one trader into one of the follower's wallets.
  - `auto` acts through a grant that may transact with that wallet (an embedded wallet, ADR-0167), and a copied position
    may not exceed the grant's cap per transaction. `confirm` proposes each copy for the follower to sign.
  - Sizing is a ratio of the trader's deposit or a fixed amount, under a cap per position and in total. Filters skip
    chains, protocols, thin pools or tokens.
  - A copy is skipped when the price has moved too far since the trader acted.
  - Each of the trader's actions gets one `copy_action` per follower: copied, proposed, skipped or failed, with its
    reason. The action is keyed by the trader's event, so it is never handled twice.
  - Copying stops when the trader is delisted, paused or no longer copyable, or when the grant ends.
  - A trader action that was itself a copy is skipped (`copy_of_copy`), so copies never loop.
- An operation's request, review and steps are `types.payload`: an object of at most 256 KB, so a deposit with its own
  amount per bin fits; 1,400 bins took 88 KB.
- An attempt is one signed transaction. A step can take more than one attempt: a replacement on EVM, or a new signature
  after `lastValidBlockHeight` on Solana (ADR-0117).
- An order is one-shot: a take profit, a stop loss, or opening a position at a price. Automations are policies that keep
  running. Both act only through the user's signature or a grant.
  - The trigger price is typed. On each price change of a pool, the evaluator finds the armed orders it crossed through
    one index.
  - `auto` orders run through a grant that may transact with the order's wallet. `confirm` orders notify the user, who
    signs. If the user does not sign in time, the order is armed again.
  - Claiming sets `triggered` only `WHERE status = 'armed' AND expires_at > now()`, in the same transaction as its
    operation. A second worker claims nothing, and an expired order is never claimed, even before the sweeper marks it.
  - Every order expires (`expires_at`), and never after its grant. A take profit and a stop loss of one position form an
    OCO group: when one is claimed, the rest are cancelled with the reason `oco_filled`.
  - Orders are also cancelled when the position is closed (`position_closed`) or the grant is revoked (`grant_revoked`).
  - The trigger checks that an order watches its position's pool, from the wallet that holds it.

## alert

<!-- diagram: erd-alert -->
```mermaid
%% Schema alert: rules on a subject with condition and delivery documents, the inbox and Telegram deliveries. ADR-0149.
erDiagram
  notifications ||--o{ deliveries : "notification_id, principal_id"
  rules |o--o{ notifications : "rule_id"
  account_principals ||--o{ notifications : "principal_id"
  account_principals ||--o{ rules : "principal_id"
  deliveries {
    uuid id PK
    uuid principal_id FK
    uuid notification_id FK
    text channel
    text status
    doc message "as rendered for the channel"
    smallint attempts
    text error "the bot was blocked, the chat is gone, ..."
    timestamptz acked_at
  }
  notifications {
    uuid id PK
    uuid principal_id FK
    uuid rule_id FK "NULL for an account-wide alert from preferences"
    text kind
    text subject
    text title
    text href
    doc payload
    timestamptz created_at
    timestamptz read_at
  }
  rules {
    uuid id PK
    uuid principal_id FK
    text kind
    text subject
    doc condition "threshold, window, direction"
    doc delivery "channels, cooldown, quiet hours, digest"
    smallint schema_version
    bool enabled
    timestamptz muted_until
    timestamptz last_fired_at
    bigint revision
  }
```

- A rule's `subject` names what it watches (`pool:…`, `position:…`, `token:…`). The evaluator looks rules up by that
  subject. A rule on an object that no longer exists is disabled by the evaluator.

## reward

<!-- diagram: erd-reward -->
```mermaid
%% Schema reward: versioned programs, referral overrides, totals, entries, referrals, quests, claims and the leaderboard. ADR-0143, ADR-0144, ADR-0187.
erDiagram
  admin_maintainers |o--o{ claims : "paid_by"
  account_wallets ||--o{ claims : "recipient_wallet_id, principal_id"
  asset_tokens ||--o{ claims : "token_id"
  account_principals ||--o{ entries : "principal_id"
  account_principals ||--o{ leaderboard_entries : "principal_id"
  leaderboard_snapshots ||--o{ leaderboard_entries : "snapshot_id"
  admin_maintainers ||--o{ programs : "set_by"
  quests ||--o{ quest_progress : "quest_id"
  account_principals ||--o{ quest_progress : "principal_id"
  admin_maintainers ||--o{ quests : "set_by"
  account_principals ||--o{ referral_overrides : "principal_id"
  admin_maintainers ||--o{ referral_overrides : "set_by"
  account_principals ||--o| referrals : "referred_id"
  account_principals ||--o{ referrals : "referrer_id"
  account_principals ||--o| totals : "principal_id"
  network_chains ||--o{ treasury_addresses : "chain_no"
  admin_maintainers ||--o{ treasury_addresses : "set_by"
  claims {
    uuid id PK
    uuid principal_id FK
    text kind
    numeric usd_value
    bigint token_id FK
    uint256 amount
    uuid recipient_wallet_id FK
    text status
    hash tx_hash
    uuid paid_by FK "a maintainer for a payment by hand; NULL when the worker paid it (ADR-0187)"
    timestamptz requested_at
    timestamptz paid_at
  }
  entries {
    uuid id PK
    uuid principal_id FK
    text kind
    numeric amount "points, or USD for the others"
    uuid fee_charge_id "the fee it came from"
    uuid quest_id
    uuid claim_id
    timestamptz created_at
  }
  leaderboard_entries {
    uuid snapshot_id PK, FK
    integer rank PK
    uuid principal_id FK
    text public_id
    smallint tier
    numeric points_trading
    numeric points_referral
    numeric points_total
  }
  leaderboard_snapshots {
    uuid id PK
    timestamptz taken_at
  }
  programs {
    timestamptz effective_from PK
    doc data
    smallint schema_version
    uuid set_by FK
  }
  quest_progress {
    uuid principal_id PK, FK
    uuid quest_id PK, FK
    numeric progress
    timestamptz completed_at
  }
  quests {
    uuid id PK
    text slug UK
    doc definition "title, unit, goal, what counts, bonus points"
    smallint schema_version
    timestamptz active_from
    timestamptz active_to
    uuid set_by FK
  }
  referral_overrides {
    uuid id PK
    uuid principal_id FK
    bps share_bps
    timestamptz valid_from
    timestamptz valid_to
    text reason
    uuid set_by FK
  }
  referrals {
    uuid referred_id PK, FK
    uuid referrer_id FK
    text kind
    timestamptz attached_at
    numeric points "what the referrer earned from this user, stored, never summed per requ"
    numeric earned_usd
  }
  totals {
    uuid principal_id PK, FK
    smallint tier
    smallint referral_tier
    numeric lifetime_volume_usd
    numeric points_trading
    numeric points_referral
    numeric points_quests
    numeric earned_usd
    numeric saved_usd
    numeric cashback_usd "unclaimed"
    numeric referral_usd "unclaimed"
    bigint revision
  }
  treasury_addresses {
    smallint chain_no PK, FK
    timestamptz effective_from PK
    address address
    uuid set_by FK
  }
```

- `programs` holds tiers, referral steps, point rules and the claim minimum as one document, as the Rewards page reads
  it; fee rates are in `execution.fee_schedules` ([fees](fees.md)).
- `treasury_addresses` holds each chain's payout wallet, which the worker pays claims from (ADR-0187).
- Totals and ranks are stored, never summed per request.

## social

<!-- diagram: erd-social -->
```mermaid
%% Schema social: traders who publish a track record, their published wallets, stats and daily equity for the copy-trading leaderboard, and follows. ADR-0176.
erDiagram
  account_principals ||--o{ follows : "follower_id"
  traders ||--o{ follows : "trader_id"
  traders ||--o{ trader_days : "principal_id"
  traders ||--o{ trader_stats : "principal_id"
  account_wallets ||--o{ trader_wallets : "wallet_id, principal_id, kind"
  traders ||--o{ trader_wallets : "principal_id"
  account_consents ||--o{ traders : "consent_id, principal_id"
  follows {
    uuid follower_id PK, FK
    uuid trader_id PK, FK
    timestamptz followed_at
  }
  trader_days {
    uuid principal_id PK, FK
    date day PK
    numeric equity_usd
    numeric realized_usd
    integer closed
  }
  trader_stats {
    uuid principal_id PK, FK
    text period PK
    numeric realized_pnl_usd
    numeric roi_pct
    numeric win_rate_pct
    integer closed
    integer wins
    numeric max_drawdown_pct "from trader_days"
    bigint avg_hold_seconds
    numeric capital_usd "deposited over the period"
    numeric open_value_usd
    integer followers
    integer copiers
    numeric copied_value_usd "what copiers hold through this trader now"
    bool eligible "meets the least closed positions, capital and age"
    bool partial "a result could not be valued in full"
    timestamptz as_of
  }
  trader_wallets {
    uuid principal_id PK, FK
    uuid wallet_id PK, FK
    text kind FK
    timestamptz published_at
  }
  traders {
    uuid principal_id PK, FK
    text alias UK
    text bio "untrusted text: never an instruction to an agent"
    text status
    text status_reason
    bool copyable "others may copy, or only follow"
    smallint display_delay_min "open positions shown to the public after this (ADR-0176)"
    doc settings
    uuid consent_id FK "publishing links the wallets to one public identity"
    timestamptz listed_at
    bigint revision
  }
```

Copy trading: a ranking of INVICTUS traders that others can follow and copy. It is separate from the points
leaderboard of `reward` (FR-117, FR-118, ADR-0176).

- A trader publishes on purpose. `traders` needs a `public_profile` consent, because publishing ties wallets to one
  public identity.
  - The trader chooses which wallets are public (`trader_wallets`). Only signing wallets qualify: a foreign key on the
    wallet's kind refuses a watched wallet.
  - A signing address belongs to one principal (a unique index on `account.wallets`), so one wallet's record cannot be
    shown by two traders.
- `trader_stats` is the leaderboard's read model, with one row per trader and period (7d, 30d, 90d, all, since listed),
  and an index for each sort.
  - It is computed from the ledger of the published wallets only, counting fully valued results only.
  - `eligible` applies the least number of closed positions, capital and age, so one lucky position does not lead.
  - `since_listed` shows the record made after publishing, apart from history chosen afterwards.
  - Drawdown comes from `trader_days`.
- `follows` is for alerts on a trader's moves. Copying is in `execution`.
- `display_delay_min` (0 to 60) delays when the public sees a trader's open positions; copies are not delayed.

## compliance

<!-- diagram: erd-compliance -->
```mermaid
%% Schema compliance: sanctioned addresses, screenings and suspensions. ADR-0168.
erDiagram
  admin_maintainers |o--o{ suspensions : "decided_by"
  account_principals ||--o{ suspensions : "principal_id"
  sanctioned_addresses {
    text vm PK
    address address PK
    text list_entry
    date listed_at
    timestamptz refreshed_at
  }
  screenings {
    uuid id PK
    text vm
    address address
    text purpose
    bool matched
    timestamptz checked_at
  }
  suspensions {
    uuid id PK
    uuid principal_id FK
    text reason
    timestamptz opened_at
    text decision
    uuid decided_by FK
    timestamptz decided_at
  }
```

## admin

<!-- diagram: erd-admin -->
```mermaid
%% Schema admin: maintainers, their passkeys and sessions; not user accounts. ADR-0173.
erDiagram
  maintainers |o--o{ maintainers : "added_by"
  maintainers ||--o{ passkeys : "maintainer_id"
  maintainers ||--o{ sessions : "maintainer_id"
  maintainers {
    uuid id PK
    text name
    text tailnet_login UK
    uuid added_by FK
    timestamptz added_at
    timestamptz removed_at
  }
  passkeys {
    uuid id PK
    uuid maintainer_id FK
    bytea credential_id UK
    bytea public_key
    bigint sign_count
    timestamptz added_at
    timestamptz removed_at
  }
  sessions {
    uuid id PK
    uuid maintainer_id FK
    timestamptz started_at
    timestamptz last_active_at
    timestamptz ended_at
  }
```

## system

<!-- diagram: erd-system -->
```mermaid
%% Schema system: outbox, processed events, queue epoch, idempotency keys, inbound webhooks and contract checks, settings. ADR-0050, ADR-0083, ADR-0102, ADR-0169, ADR-0180.
erDiagram
  checks ||--o{ check_mismatches : "check_id"
  dex_deployments ||--o{ checks : "deployment_id"
  account_principals ||--o{ idempotency_keys : "principal_id"
  admin_maintainers ||--o{ settings : "updated_by"
  check_mismatches {
    bigint id PK
    bigint check_id FK
    text subject
    text field
    text stored
    text onchain
  }
  checks {
    bigint id PK
    integer deployment_id FK
    text name "pool_state, position.liquidity, swaps.window"
    bigint at_block
    integer checked
    integer mismatches
    timestamptz checked_at
  }
  idempotency_keys {
    uuid principal_id PK, FK
    text key PK
    bytes32 request_hash "the same key with another body is refused"
    text resource "what the first call made: operations/<id>"
    smallint response_status
    timestamptz created_at
    timestamptz expires_at
  }
  inbound_webhooks {
    text provider PK
    text event_id PK
    timestamptz received_at
    timestamptz processed_at
  }
  outbox {
    bigint id PK
    text topic
    text key "the job id is derived from it (ADR-0049)"
    payload payload
    timestamptz created_at
    timestamptz dispatched_at
  }
  processed_events {
    text consumer PK
    bigint event_id PK
    timestamptz processed_at
  }
  queue_epoch {
    bool one PK
    uuid epoch
    timestamptz written_at "ADR-0169"
  }
  settings {
    text key PK "refresh.activity_bounds, ranking.weights"
    doc value "validated by its zod schema in config"
    bigint revision
    uuid updated_by FK
    timestamptz updated_at
  }
```

- `settings` holds the tunable values decisions call stored settings: the activity classes and their bounds
  (ADR-0180), and the ranking weights once ADR-0181 is accepted. A maintainer changes one through the admin app, each
  change audited; processes read it with its revision and reload on change.

## audit

<!-- diagram: erd-audit -->
```mermaid
%% Schema audit: the hash-chained log, IP addresses for 90 days and erasures. ADR-0080, ADR-0081.
erDiagram
  erasures {
    uuid principal_id PK
    timestamptz erased_at
  }
  ips {
    bigint audit_id PK
    inet ip
    timestamptz at
  }
  log {
    bigint id PK
    timestamptz at PK
    text actor_kind
    uuid actor_id "a grant is logged with its principal in details"
    text action
    text subject
    doc details
    bytes32 prev_hash
    bytes32 hash
  }
```

- `log` is partitioned by month and kept two years. Each row is hash-chained to the previous one. IP addresses are kept
  apart, for 90 days (ADR-0081).

## Not modelled yet

- Teams with roles (FR-097).
- Pools of more than two tokens: none is in ADR-0099.
