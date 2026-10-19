# Data model

**Status: proposal.** Its rules are [ADR-0175](../decisions/ADR-0175.md), which stays `Proposed` until the owner accepts
it; no migration is written before then. Every table here traces to a requirement or an ADR; the practices and the
measurements behind them are in `invictus-research/2026-10-schema-practices`.

One Postgres 18 with TimescaleDB holds everything (ADR-0047). Tables are grouped into schemas by who writes them and how
long their rows live, so grants follow schemas.

| Schema | Holds | Written by | Lifetime |
| --- | --- | --- | --- |
| `core` | Domains (`uint256`, `int256`, `bytes20`, `bytes32`) and shared functions; no tables | `migrator` | — |
| `registry` | Chains, deployments, tokens and pools, with their metadata, tags, risks and lists | `worker`, `indexer`, `admin` (lists) | Kept |
| `onchain` | Raw chain facts: blocks, heads, cursors, reorgs, swap and position events | `indexer` | Events 30 days; the rest kept |
| `market` | State derived from `onchain` and providers: pool state, windows, candles, stats, prices | `indexer`, `worker` | Short candles 7 days; the rest kept or replaced |
| `app` | Users' data, each row under its account's row-level security | `api`, `worker` | Kept until the user's erasure (ADR-0025, ADR-0080) |
| `ops` | Maintainers, platform settings, the outbox, the audit log and checks | `admin`, `worker`, `api` (insert) | Audit two years; the rest kept |

## Roles

Tables are owned by `migrator`. No other role owns a table, is a superuser or has `BYPASSRLS` (ADR-0037).

| Role | `registry` | `onchain` | `market` | `app` | `ops` |
| --- | --- | --- | --- | --- | --- |
| `api` | read | read heads | read | read and write under RLS | read settings, flags, access, sanctions; insert outbox and audit |
| `worker` | write metadata, tags, risks, pools | write `tracked_addresses` | write prices, windows, stats | named cross-account jobs, through policies for `worker` | outbox, processed events, epoch, sanctions, checks, usage |
| `indexer` | read; write pools found by factories | write | write state, candles, windows | none | insert outbox, usage |
| `admin` | write `token_list_entries` | read heads | read | update `accounts.status`, `claims`; read support views | write its tables; insert audit |
| `readonly` | read | read | read | support views only | read, except passkeys |

## Rules

The rules of ADR-0175, in short:

- **Keys.** `app` and `ops` records use `uuid DEFAULT uuidv7()`. Registry rows use `bigint GENERATED ALWAYS AS
  IDENTITY` with their natural key unique, and chains use `smallint`. Events use their natural key. Nothing uses
  `serial`.
- **Types.**
  - Amounts use `core.uint256` and `core.int256`.
  - Addresses and hashes are `bytea`, with a length that fits the chain's VM.
  - Prices and USD values are `numeric`.
  - Text is `text` with a `CHECK`, and a closed set of values is a `CHECK` too, never an enum.
  - Times are `timestamptz`.
- **Ownership.**
  - Every `app` row carries `account_id`.
  - A child references its parent by `(parent_id, account_id)`, as a composite foreign key to `UNIQUE (id,
    account_id)`. Foreign key checks bypass row-level security, so this stops a row from being attached to another
    account's wallet or operation.
- **Row-level security.**
  - Each policy compares only the row's own columns with
    `nullif(current_setting('app.account_id', true), '')::uuid`, in both `USING` and `WITH CHECK`.
  - The `nullif` form matters: after a transaction that set the account, the setting reads as `''`, and a plain cast
    fails on every query.
- **Hypertables.**
  - Only events and candles are hypertables, and their primary key includes the time column.
  - Hypertables reference registry tables. No foreign key ever points at a hypertable, because one blocks retention
    and compression.
- **Writes.**
  - Append-only tables reject `UPDATE` with a trigger: events, ledger, audit, reorgs and checks.
  - Every idempotency key is a unique constraint.
  - A rule that only one row may be active is a partial unique index on `WHERE removed_at IS NULL`.
  - Rows that are updated in place often use `fillfactor` 50 to 70.
- **Deletes.** Nothing is deleted except by retention policies and the erasure function. Foreign keys are
  `ON DELETE RESTRICT`.

The policy every `app` table gets, with `positions` as the example:

```sql
ALTER TABLE app.positions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON app.positions TO api
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
ALTER TABLE app.positions
  ADD FOREIGN KEY (wallet_id, account_id) REFERENCES app.wallets (id, account_id);
```

Each api transaction starts with `SELECT set_config('app.account_id', $1, true)`, which PgBouncer's transaction mode
keeps within the transaction (ADR-0053).

## registry

<!-- diagram: erd-registry -->
```mermaid
%% Schema registry: chains, deployments, tokens and pools; slow-changing, public. ADR-0175 (proposed), ADR-0106.
erDiagram
  chains ||--o{ deployments : hosts
  chains ||--o{ tokens : issues
  deployments ||--o{ pools : creates
  tokens ||--o{ pools : "token0, token1"
  tokens ||--o{ token_metadata : "declared by source"
  tokens ||--o{ token_tags : tagged
  tokens ||--o{ token_risks : "checked by source"
  tokens ||--o{ token_list_entries : listed
  pools ||--|| pool_heat : "read tier"
  chains {
    smallint chain_no PK
    text caip2 UK
    text vm "evm or svm"
    boolean enabled
  }
  deployments {
    bigint deployment_id PK
    smallint chain_no FK
    text protocol
    text family
    text role "factory, position_manager, router, ..."
    bytea address
    bytes32 expected_codehash
    text identity_status
  }
  tokens {
    bigint token_id PK
    smallint chain_no FK
    text kind "native, contract, mint"
    bytea address "null for native"
    smallint decimals "null when unknown"
    text trust_tier
    text issuance "canonical or bridged"
  }
  token_metadata {
    bigint token_id PK
    text source PK
    text symbol
    text name
    text logo_url
  }
  token_tags {
    bigint token_id PK
    text tag PK
    text source PK
  }
  token_risks {
    bigint token_id PK
    text source PK
    boolean honeypot
    integer sell_tax_bps
    boolean mint_authority
    boolean freeze_authority
    timestamptz checked_at
  }
  token_list_entries {
    text list PK
    bigint token_id PK
    text tier
    uuid added_by FK
  }
  pools {
    bigint pool_id PK
    smallint chain_no
    bigint deployment_id FK
    bigint token0_id FK
    bigint token1_id FK
    bytea pool_ref "address or v4 pool id"
    integer fee_pips
    integer tick_spacing
    integer bin_step
    bytes20 hooks_address
    text status "discovered, verified, disabled"
  }
  pool_heat {
    bigint pool_id PK
    text tier "hot, warm, cooling, cold"
    timestamptz last_viewed_at
  }
```

- `chains` holds the seven chains of `core`'s `CHAINS`. Finality is not configured here: it follows each chain's
  signals in code (ADR-0113).
- `deployments` mirrors `protocols/deployments/`, synced by the `migrate` role. A pool is `verified` only when its
  factory's identity is checked (FR-007, ADR-0118).
- `tokens.decimals` is NULL when it is unknown, never a default. A native coin is one row with no address.
- `token_metadata` holds one row per source, so the interface can say who declared a name (FR-008).
- `token_risks` holds honeypot, sell tax, mint and freeze authority per source (FR-048, ADR-0110).
- `pools` checks the columns of each family in one `CHECK`: v2 needs `stable`, v3 needs a fee and a tick spacing, v4
  needs a key and a hook, LB needs a bin step, and Solana pools need an account. A bad pool is quarantined with its
  reason.
- `pool_heat` holds the read tier of ADR-0092, updated often, at `fillfactor` 50.
- Search (FR-005) uses `pg_trgm` indexes on token symbols and names.

## onchain

<!-- diagram: erd-onchain -->
```mermaid
%% Schema onchain: raw chain facts written by the indexer; events are hypertables kept 30 days. ADR-0094, ADR-0095, ADR-0097.
erDiagram
  registry_chains ||--|| chain_heads : head
  registry_chains ||--o{ blocks : records
  registry_chains ||--o{ checkpoints : cursors
  registry_chains ||--o{ reorgs : logs
  registry_pools ||--o{ swap_events : "hypertable, no FK into it"
  registry_deployments ||--o{ position_events : "hypertable, no FK into it"
  registry_chains ||--o{ day_blocks : "day boundaries"
  blocks {
    smallint chain_no PK
    bigint block_number PK
    bytes32 block_hash
    bytes32 parent_hash
    timestamptz block_time
  }
  chain_heads {
    smallint chain_no PK
    bigint latest_block
    bigint safe_block
    bigint finalized_block
  }
  checkpoints {
    smallint chain_no PK
    text dataset PK
    text scope PK
    bigint cursor_block
    bytes32 cursor_hash
    bigint revision "compare-and-swap"
  }
  reorgs {
    bigint reorg_id PK
    smallint chain_no
    bigint from_block
    timestamptz detected_at
  }
  swap_events {
    bytea event_key PK
    timestamptz block_time PK
    smallint chain_no
    bigint pool_id FK
    bigint block_number
    bytea tx_hash
    int256 amount0
    int256 amount1
    uint256 sqrt_price
    integer tick
    bytea sender "never sent to clients"
  }
  position_events {
    bytea event_key PK
    timestamptz block_time PK
    bigint deployment_id FK
    bigint pool_id FK
    bytea position_key
    text kind "transfer, increase, decrease, collect"
    int256 liquidity_delta
    uint256 amount0
    uint256 amount1
    bytea to_owner
  }
  event_conflicts {
    bigint conflict_id PK
    smallint chain_no
    bytea event_key
    jsonb delivered
  }
  tracked_addresses {
    text vm PK
    bytea address PK
    integer holders "accounts that follow it"
  }
  day_blocks {
    smallint chain_no PK
    date day PK
    bigint block_number
  }
```

- `swap_events` and `position_events` are hypertables:
  - daily chunks;
  - retention after 30 days;
  - columnstore on chunks older than the deepest reorg window, segmented by pool;
  - primary key `(event_key, block_time)`, where `event_key` is a hash of the transaction, the pool or deployment, and
    the ordinal, so an event is never written twice (NFR-015).
- A trigger refuses an event whose block hash differs from the one in `blocks`. A rollback deletes the rows above the
  fork point and logs it in `reorgs` (ADR-0095).
- `checkpoints` is advanced only by a `SECURITY DEFINER` function that compares the revision and the cursor hash
  (ADR-0094).
- `tracked_addresses` is how the indexer learns which owners to follow without reading `app`. The worker keeps it from
  `app.wallets`. It holds no account id.
- `sender` and `recipient` count distinct traders and are never sent to a client (FR-025).

## market

<!-- diagram: erd-market -->
```mermaid
%% Schema market: state derived from onchain and providers; rebuilt from its sources. ADR-0097, ADR-0105, ADR-0159.
erDiagram
  registry_pools ||--|| pool_state : latest
  registry_pools ||--|| pool_liquidity : depth
  registry_pools ||--o{ pool_windows : "one per timeframe"
  registry_pools ||--o{ candles_short : "hypertable, 7 days"
  registry_pools ||--o{ candles_long : "hypertable, kept"
  registry_pools ||--o{ pool_stats_daily : "hypertable, kept"
  registry_tokens ||--|| token_prices : "USD price"
  pool_state {
    bigint pool_id PK
    bigint block_number
    uint256 sqrt_price
    integer tick
    integer active_bin_id
    uint256 liquidity
    uint256 reserve0
    uint256 reserve1
    bigint revision
  }
  pool_liquidity {
    bigint pool_id PK
    bigint block_number
    jsonb distribution "ticks or bins"
    bigint revision
  }
  pool_windows {
    bigint pool_id PK
    text timeframe PK "5m to 1d"
    smallint chain_no
    numeric volume_usd
    numeric fees_usd
    integer price_change_bps
    integer apr_bps
    numeric tvl_usd
    integer distinct_traders
  }
  candles_short {
    bigint pool_id PK
    text resolution PK "1s to 30m"
    timestamptz bucket PK
    numeric open
    numeric high
    numeric low
    numeric close
    uint256 volume0
    uint256 volume1
  }
  candles_long {
    bigint pool_id PK
    text resolution PK "1h, 4h, 1d"
    timestamptz bucket PK
    numeric close
  }
  pool_stats_daily {
    bigint pool_id PK
    date day PK
    numeric tvl_usd
    numeric volume_usd
    numeric fees_usd
  }
  token_prices {
    bigint token_id PK
    numeric price_usd
    text state "exact, stale, unavailable, disputed"
    numeric circulating_supply
    timestamptz observed_at
  }
  fx_rates {
    text currency PK
    numeric usd_rate
    timestamptz observed_at
  }
```

- `pool_state` and `pool_liquidity` hold the latest state, with its revision. They seed Redis after a restart
  (ADR-0159).
- `pool_windows` has one row per pool and timeframe. It is updated at ingest and serves the directory's sorts and
  filters beyond the cached first pages (FR-001 to FR-004). `chain_no` is copied into it so that the chain filter
  needs no join.
- `candles_short` holds 1 second to 30 minutes and is dropped after 7 days. `candles_long` holds 1 hour to 1 day, and
  `pool_stats_daily` holds daily stats; both are kept and compressed after 7 days (ADR-0097).
- A candle's prices are exact decimals of quote per base. USD mode multiplies by the price series and does not store
  it.
- `token_prices` carries the value state of ADR-0024 and the circulating supply behind market cap (ADR-0105).

## app: accounts

<!-- diagram: erd-app-account -->
```mermaid
%% Schema app, accounts: every row carries account_id, checked by row-level security; children reference (id, account_id). ADR-0037, ADR-0175 (proposed).
erDiagram
  accounts ||--o{ identities : "signs in with"
  accounts ||--o{ sessions : has
  accounts ||--o{ wallets : owns
  accounts ||--|| settings : has
  accounts ||--o{ consents : gives
  accounts ||--o{ rpc_endpoints : adds
  accounts ||--o{ watchlist_entries : watches
  accounts ||--o{ saved_views : saves
  accounts ||--o{ data_requests : asks
  accounts {
    uuid id PK
    text privy_user_id UK
    text handle UK "referral code"
    text status "active, suspended, closed, erased"
    boolean leaderboard_opt_out
    timestamptz closed_at
    timestamptz erased_at
  }
  identities {
    uuid id PK
    uuid account_id FK
    text provider "google, telegram, wallet"
    text subject
    timestamptz unlinked_at
  }
  sessions {
    uuid id PK
    uuid account_id FK
    text privy_session_id UK
    text device
    timestamptz last_active_at
    timestamptz revoked_at
  }
  wallets {
    uuid id PK
    uuid account_id FK
    text vm
    bytea address
    text kind "embedded, linked, imported"
    text label
    timestamptz removed_at
  }
  settings {
    uuid account_id PK
    jsonb trading
    jsonb liquidity
    jsonb gas
    jsonb alerts
    jsonb network
    bigint revision
  }
  consents {
    uuid id PK
    uuid account_id FK
    text kind "analytics, risk, automation, terms"
    text text_version
    timestamptz withdrawn_at
  }
  rpc_endpoints {
    uuid id PK
    uuid account_id FK
    smallint chain_no
    bytea url_encrypted
  }
  watchlist_entries {
    uuid account_id PK
    bigint pool_id PK
  }
  saved_views {
    uuid id PK
    uuid account_id FK
    text name
    jsonb definition
    bigint revision
  }
  data_requests {
    uuid id PK
    uuid account_id FK
    text kind "export, erasure"
    text status
    timestamptz verified_at
  }
```

- Closing an account sets `closed_at`; erasure leaves a tombstone holding only `id` and `erased_at` (ADR-0080).
- A wallet address is unique per account and family while it is active. A constraint trigger keeps five per family
  (FR-085).
- `settings` holds one validated document per section, with a revision (ADR-0056). `rpc_endpoints.url_encrypted` uses
  the field encryption key (FR-094).
- Step-up challenges live in Redis for 60 seconds, not here (ADR-0165).

## app: portfolio

<!-- diagram: erd-app-portfolio -->
```mermaid
%% Schema app, portfolio: positions and their ledger outlive the 30 days of raw events. ADR-0098, ADR-0102, ADR-0146.
erDiagram
  wallets ||--o{ positions : holds
  positions ||--o{ ledger_entries : "append-only"
  positions ||--o| position_replays : "EVM, at close"
  wallets ||--o{ wallet_balances : has
  wallets ||--o{ wallet_transfers : "in and out"
  wallets ||--o{ wallet_snapshots : "one per day"
  positions {
    uuid id PK
    uuid account_id FK
    uuid wallet_id FK
    bigint pool_id FK
    bigint deployment_id FK
    bytea position_key
    integer tick_lower
    integer tick_upper
    uint256 liquidity
    text status "open, closed"
    text verification "verified, unverified, simulated"
    bigint revision
  }
  ledger_entries {
    uuid id PK
    uuid account_id FK
    uuid position_id FK
    uuid operation_id FK "null when made elsewhere"
    text kind "deposit, withdraw, collect, transfer_in, gas, fee_paid, correction"
    int256 amount0
    int256 amount1
    numeric usd_value
    text value_state
    bytea tx_hash
    integer log_index
    uuid corrects_entry_id FK
  }
  position_replays {
    uuid position_id PK
    uuid account_id FK
    jsonb points "96 prices"
  }
  wallet_balances {
    uuid wallet_id PK
    bigint token_id PK
    uuid account_id FK
    uint256 amount
    bigint block_number
  }
  wallet_transfers {
    uuid id PK
    uuid account_id FK
    uuid wallet_id FK
    bigint token_id FK
    text direction "in, out"
    uint256 amount
    bytea tx_hash
    integer log_index
  }
  wallet_snapshots {
    uuid wallet_id PK
    date day PK
    uuid account_id FK
    numeric net_worth_usd
    jsonb holdings
  }
```

- A position belongs to a wallet, so it is under its account's security and goes with an erasure. `(deployment_id,
  position_key)` matches its events in `onchain.position_events` by value, not by foreign key.
- `ledger_entries` is append-only:
  - each entry is unique by `(position_id, kind, tx_hash, log_index)`;
  - a correction is a new entry pointing at the one it corrects (FR-071, ADR-0146);
  - the ledger keeps a position's history after its raw events are dropped.
- `wallet_snapshots` is a cache rebuilt from the ledger and the daily reads (ADR-0098).

## app: operations

<!-- diagram: erd-app-operations -->
```mermaid
%% Schema app, operations: idempotent from signing to finality; fees charged once. ADR-0114, ADR-0117, ADR-0142, ADR-0167.
erDiagram
  wallets ||--o{ operations : sends
  operations ||--|{ operation_steps : "ordered steps"
  operation_steps ||--o{ attempts : "signed attempts"
  operations ||--o{ reservations : reserves
  operations ||--o{ fee_charges : "one per fee kind"
  wallets ||--o{ nonces : "one per chain"
  wallets ||--o{ automation_rules : "opt-in"
  automation_rules |o--o{ operations : starts
  operations {
    uuid id PK
    uuid account_id FK
    uuid wallet_id FK
    text kind "zap_in, close, collect, send, bridge, ..."
    text status
    text idempotency_key "unique per account"
    jsonb review "as confirmed"
    uuid automation_rule_id FK
  }
  operation_steps {
    uuid id PK
    uuid account_id FK
    uuid operation_id FK
    smallint seq
    smallint chain_no
    text kind "approve, swap, mint, fee, ..."
    text status
  }
  attempts {
    uuid id PK
    uuid account_id FK
    uuid step_id FK
    smallint chain_no
    bigint nonce
    bytea signed_bytes "stored before broadcast"
    bytea tx_hash UK
    text outcome
    uuid replaces_attempt_id FK
  }
  nonces {
    uuid wallet_id PK
    smallint chain_no PK
    uuid account_id FK
    bigint next_nonce
  }
  reservations {
    uuid id PK
    uuid account_id FK
    uuid operation_id FK
    uuid wallet_id FK
    bigint token_id FK
    uint256 amount
    timestamptz released_at
  }
  fee_charges {
    uuid id PK
    uuid account_id FK
    uuid operation_id FK
    text fee_kind "swap, platform, performance"
    bigint token_id FK
    uint256 amount
    integer rate_bps
  }
  automation_rules {
    uuid id PK
    uuid account_id FK
    uuid wallet_id FK
    text kind
    jsonb rule
    jsonb policy
    uuid consent_id FK
    timestamptz disabled_at
  }
```

- Idempotency is enforced by unique constraints:
  - an operation is unique by `(account_id, idempotency_key)`;
  - an attempt is unique by `(chain_no, tx_hash)`, and its signed bytes are written before the first broadcast
    (ADR-0117);
  - a fee is unique by `(operation_id, fee_kind)`, so a fee is charged once (ADR-0142).
- `nonces` and `reservations` are taken `FOR UPDATE` in a fixed order, and the ledger and reservations run at
  `SERIALIZABLE` (ADR-0056).
- `automation_rules` records the policy the user approved and its consent. Every operation it starts names it
  (ADR-0167).

## app: alerts and rewards

<!-- diagram: erd-app-engagement -->
```mermaid
%% Schema app, alerts and rewards: totals stored on the account, never summed per request. ADR-0143, ADR-0144, ADR-0149.
erDiagram
  accounts ||--o{ alert_rules : sets
  alert_rules ||--o{ notifications : fires
  notifications ||--o{ deliveries : "telegram"
  accounts ||--|| reward_accounts : totals
  accounts ||--o{ reward_entries : earns
  accounts ||--o| referrals : "referred by"
  accounts ||--o{ quest_progress : pursues
  accounts ||--o{ claims : claims
  leaderboard_snapshots ||--|{ leaderboard_entries : ranks
  alert_rules {
    uuid id PK
    uuid account_id FK
    text kind
    jsonb target
    jsonb threshold
    integer cooldown_s
    timestamptz muted_until
    timestamptz last_fired_at
  }
  notifications {
    uuid id PK
    uuid account_id FK
    uuid alert_rule_id FK
    text kind
    jsonb payload
    timestamptz read_at
  }
  deliveries {
    uuid id PK
    uuid account_id FK
    uuid notification_id FK
    text channel
    text status "pending, acked, failed"
  }
  reward_accounts {
    uuid account_id PK
    smallint tier "1 to 6"
    numeric lifetime_volume_usd
    numeric points
    numeric cashback_usd
    bigint revision
  }
  reward_entries {
    uuid id PK
    uuid account_id FK
    text kind "points, cashback, referral_credit, quest"
    numeric amount
    uuid fee_charge_id FK
  }
  referrals {
    uuid referred_account_id PK
    uuid referrer_account_id FK
    text kind "direct, indirect"
    integer share_bps
  }
  quest_progress {
    uuid account_id PK
    uuid quest_id PK
    timestamptz completed_at
  }
  claims {
    uuid id PK
    uuid account_id FK
    bigint token_id FK
    uint256 amount
    uuid recipient_wallet_id FK
    text status "pending, paid, unknown"
    bytea tx_hash
  }
  leaderboard_snapshots {
    uuid id PK
    timestamptz taken_at
  }
  leaderboard_entries {
    uuid snapshot_id PK
    integer rank PK
    text pseudonym
    numeric points
  }
```

- `reward_accounts` holds the totals and is updated in the same transaction as each `reward_entries` row (ADR-0143).
- `referrals` is visible to both the referred account and the referrer, through two row-local policies.
- `leaderboard_entries` is readable by every account through a view without `account_id`. A user finds their own rank
  through a function.

## ops

<!-- diagram: erd-ops -->
```mermaid
%% Schema ops: maintainers, platform settings, delivery plumbing and the audit log. ADR-0050, ADR-0081, ADR-0169, ADR-0173.
erDiagram
  maintainers ||--o{ maintainer_passkeys : "signs in with"
  maintainers ||--o{ maintainer_sessions : has
  maintainers ||--o{ access_entries : grants
  reconciliation_runs ||--o{ reconciliation_mismatches : finds
  audit_log ||--o| audit_ips : "kept 90 days"
  maintainers {
    uuid id PK
    text name
    text tailnet_login UK
    timestamptz removed_at
  }
  maintainer_passkeys {
    uuid id PK
    uuid maintainer_id FK
    bytea credential_id UK
    bytea public_key
    bigint sign_count
  }
  maintainer_sessions {
    uuid id PK
    uuid maintainer_id FK
    timestamptz last_active_at
    timestamptz ended_at
  }
  access_entries {
    uuid id PK
    text kind "invite, allow, ban"
    text subject
    text code UK
    uuid used_by_account_id
    timestamptz revoked_at
  }
  platform_settings {
    text key PK
    timestamptz effective_from PK
    jsonb value
    uuid set_by FK
  }
  fee_exemptions {
    uuid id PK
    uuid account_id
    text fee_kind
    timestamptz until
  }
  treasury_addresses {
    uuid id PK
    smallint chain_no
    text kind "fee, treasury"
    bytea address
    timestamptz effective_from
  }
  action_flags {
    smallint chain_no PK
    text protocol PK
    text action PK
    boolean enabled
    text cycle_evidence
  }
  quests {
    uuid id PK
    jsonb goal
    numeric bonus
  }
  suspensions {
    uuid id PK
    uuid account_id
    text reason
    text decision
  }
  sanctioned_addresses {
    text vm PK
    bytea address PK
    text list_entry
  }
  reconciliation_runs {
    bigint run_id PK
    smallint chain_no
    text check_name
    integer mismatches
  }
  reconciliation_mismatches {
    bigint mismatch_id PK
    bigint run_id FK
    text subject
    text stored
    text onchain
  }
  rpc_usage {
    timestamptz bucket_start PK
    text provider PK
    smallint chain_no PK
    text method PK
    text purpose PK
    bigint requests
  }
  outbox {
    bigint id PK
    text topic
    jsonb payload
    timestamptz dispatched_at
  }
  processed_events {
    text consumer PK
    bigint event_id PK
  }
  queue_epoch {
    boolean singleton PK
    uuid epoch
  }
  inbound_webhooks {
    text provider PK
    text event_id PK
    timestamptz processed_at
  }
  audit_log {
    bigint id PK
    timestamptz at
    text actor
    text action
    bytes32 prev_hash
    bytes32 hash
  }
  audit_ips {
    bigint audit_id PK
    inet ip
  }
  erasure_list {
    uuid account_id PK
    timestamptz erased_at
  }
```

- `platform_settings` and `treasury_addresses` are versioned. A change is a new row with `effective_from`, set by a
  maintainer with step-up and audited (ADR-0142, ADR-0145, ADR-0173).
- `outbox` has a partial index on undispatched rows. `processed_events` makes a consumer apply an event once
  (ADR-0050).
- `queue_epoch` holds the queue's epoch (ADR-0169).
- `audit_log` is hash-chained, partitioned by month and kept two years. `audit_ips` holds the IP addresses and is
  dropped after 90 days (ADR-0081).
- `erasure_list` is re-applied after a restore (ADR-0080).

## Retention

| Data | Kept | By |
| --- | --- | --- |
| `onchain.swap_events`, `onchain.position_events` | 30 days | TimescaleDB retention policy |
| `market.candles_short` | 7 days | Retention policy |
| `onchain.blocks` | Back to the finalized head, minus the reorg window | `prune_blocks` |
| `ops.audit_ips` | 90 days | Scheduled job |
| `ops.audit_log` | Two years, then dropped by month, keeping the last hash as an anchor | Partition drop |
| `ops.rpc_usage` | One year | Scheduled job |
| Everything else | Kept; `app` until the user's erasure | — |

## Erasure

One `SECURITY DEFINER` function runs the erasure of ADR-0080 in one transaction:

1. It deletes the account's rows in dependency order, children first:
   - deliveries, notifications, alert rules;
   - reward entries, quest progress, claims;
   - fee charges, reservations, attempts, steps, operations;
   - ledger, replays, positions, balances, transfers, snapshots, nonces, automation rules;
   - wallets, identities, sessions, consents, endpoints, views, watchlist, settings.
2. It clears the account's id from the referrals of others, and leaves a tombstone account.
3. It inserts the id into `ops.erasure_list`.

The worker then lowers `onchain.tracked_addresses`, and data indexed only for those addresses is dropped by retention.

## Migration order

1. Roles, schemas, `core` domains and functions; `REVOKE ALL … FROM PUBLIC`.
2. `registry`, `onchain`, `market`: the indexer's slice on Robinhood (ADR-0119).
3. `ops` plumbing: outbox, processed events, epoch, usage, checks, audit.
4. `app` accounts, wallets, settings; then portfolio.
5. `app` operations and `ops` fee settings and treasury: with the first transaction cycle.
6. Alerts, rewards, access and the rest of `ops`: with their milestones.

## Not in this model

- Kept elsewhere: live topic state and step-up challenges are in Redis (ADR-0158, ADR-0165), and queue jobs are in
  BullMQ.
- Added when built: personal API keys and teams (FR-097), watch-only addresses (FR-073) and agents (FR-116).
