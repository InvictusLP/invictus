import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Tokens per chain with their equivalents, groups, launchpads, metadata per declarer, anchors, risks, lists, prices
// (ADR-0104, ADR-0105), and supply read on chain: snapshots, the exclusion registry and its reviews (owner,
// 2026-10-26: circulating supply is unavailable for a token without a checked review).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE asset.groups (                                     -- console; one asset across chains and forms
  group_id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug     text NOT NULL UNIQUE,                              -- usdc, eth, sol
  name     text NOT NULL,
  class    text NOT NULL CHECK (class IN ('stable', 'native', 'hub', 'equity', 'index_fund', 'other')),
  peg      text CHECK (peg ~ '^[A-Z]{3}$')
);

CREATE TABLE asset.launchpads (                                 -- migrate (FR-009)
  launchpad_id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  name         text NOT NULL,
  website      text,
  logo_url     text
);

CREATE TABLE asset.tokens (                                     -- indexer, worker
  token_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no        smallint NOT NULL,
  vm              text NOT NULL,
  standard        text NOT NULL CHECK (standard IN ('native', 'erc20', 'spl', 'spl_2022')),
  address         types.address,                              -- NULL only for the native coin
  decimals        smallint CHECK (decimals BETWEEN 0 AND 36), -- per token and chain: USDC is 6 on Base, 18 on BSC
  symbol          text CHECK (char_length(symbol) <= 64),     -- resolved from asset.metadata by precedence
  name            text CHECK (char_length(name) <= 128),
  logo_url        text,
  group_id        smallint REFERENCES asset.groups,
  issuance        text CHECK (issuance IN ('canonical', 'bridged')),
  equivalent_id   bigint,                                     -- 1:1 by wrapping or interface: WETH to ETH
  equivalence     text CHECK (equivalence IN ('wrapper', 'interface')),
  launchpad_id    smallint REFERENCES asset.launchpads,
  trust_tier      text NOT NULL DEFAULT 'unknown'
                    CHECK (trust_tier IN ('trusted', 'community_verified', 'unknown', 'suspect')),
  tier_reason     text,
  fee_category    text CHECK (fee_category IN ('pegged', 'high', 'mid', 'low', 'micro', 'fresh')), -- ADR-0186
  fee_category_at timestamptz,
  traits          types.doc NOT NULL DEFAULT '{}',            -- Token-2022 extensions, transfer fee, ui multiplier
  created_block   bigint,
  created_on_chain_at timestamptz,                            -- token age (FR-002)
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_no, address),
  UNIQUE (token_id, chain_no),                                -- target of same-chain FKs
  FOREIGN KEY (chain_no, vm) REFERENCES network.chains (chain_no, vm),
  FOREIGN KEY (equivalent_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  CHECK ((standard = 'native') = (address IS NULL)),
  CHECK (standard = 'native' OR (standard = 'erc20' AND vm = 'evm')
    OR (standard = 'spl' AND vm = 'svm') OR (standard = 'spl_2022' AND vm = 'svm')),
  CHECK (address IS NULL OR octet_length(address) = CASE vm WHEN 'evm' THEN 20 ELSE 32 END),
  CHECK ((equivalent_id IS NULL) = (equivalence IS NULL)),
  CHECK (equivalent_id <> token_id),
  CHECK (issuance IS NULL OR group_id IS NOT NULL),
  CHECK ((fee_category IS NULL) = (fee_category_at IS NULL))
);
CREATE INDEX ON asset.tokens (equivalent_id, chain_no);
CREATE UNIQUE INDEX ON asset.tokens (chain_no) WHERE standard = 'native';
CREATE INDEX ON asset.tokens USING gin (symbol gin_trgm_ops);   -- search (FR-005)
CREATE INDEX ON asset.tokens USING gin (name gin_trgm_ops);
CREATE INDEX ON asset.tokens (address);                         -- an address found on any chain

CREATE TABLE asset.metadata (                                   -- worker; one row per declarer (FR-008)
  token_id    bigint REFERENCES asset.tokens,
  source      text,                                           -- onchain, issuer, list:<name>, ...
  symbol      text CHECK (char_length(symbol) <= 64),
  name        text CHECK (char_length(name) <= 128),
  logo_url    text,
  extra       types.doc NOT NULL DEFAULT '{}',                -- links, socials, description: untrusted text
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_id, source)
);

CREATE TABLE asset.anchors (                                    -- console; the orientation registry (ADR-0104)
  token_id         bigint PRIMARY KEY REFERENCES asset.tokens,
  tier             text NOT NULL CHECK (tier IN ('stable', 'native', 'hub', 'index_fund', 'equity')),
  rank             smallint NOT NULL,
  registry_version integer NOT NULL
);

CREATE TABLE asset.tags (                                       -- worker (FR-009)
  token_id bigint REFERENCES asset.tokens,
  tag      text CHECK (tag IN ('rwa', 'stock', 'index_fund', 'meme')),
  source   text NOT NULL,
  PRIMARY KEY (token_id, tag)
);

CREATE TABLE asset.risks (                                      -- worker; one row per checker (FR-048, ADR-0110)
  token_id     bigint REFERENCES asset.tokens,
  source       text,                                          -- simulation, goplus, rugcheck, ...
  verdict      text NOT NULL CHECK (verdict IN ('ok', 'warn', 'blocked', 'unknown')), -- what execution reads
  buy_tax_bps  types.bps,
  sell_tax_bps types.bps,
  findings     types.doc NOT NULL DEFAULT '{}',
  checked_at   timestamptz NOT NULL,
  PRIMARY KEY (token_id, source)
);

CREATE TABLE asset.list_entries (                               -- console, worker (curated and official lists)
  list       text,
  token_id   bigint REFERENCES asset.tokens,
  rank       smallint CHECK (rank > 0),                       -- by 24 h volume, refreshed daily (tokenList order)
  added_at   timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (list, token_id)
);
CREATE INDEX ON asset.list_entries (token_id);
CREATE INDEX ON asset.list_entries (list, rank);

CREATE TABLE asset.prices (                                     -- worker; latest only, history is in candles
  token_id           bigint PRIMARY KEY REFERENCES asset.tokens,
  price_usd          numeric,                                 -- NULL when unavailable
  state              text NOT NULL CHECK (state IN ('exact', 'stale', 'unavailable', 'disputed')),
  reason             text,
  routes             types.doc,                               -- the reference routes behind the median
  total_supply       types.uint256,                           -- the latest of asset.supply_snapshots
  circulating_supply types.uint256,                           -- NULL without a checked review: unavailable
  review_id          bigint,                                  -- the review behind circulating supply
  supply_source      text CHECK (supply_source IN ('erc20_total_supply', 'spl_mint_supply', 'token2022_supply',
                       'native_issuance')),
  crosscheck         types.doc,                               -- optional provider figure: never served, drift only
  block_number       bigint,
  observed_at        timestamptz NOT NULL,
  revision           bigint NOT NULL DEFAULT 0,
  CHECK ((state = 'unavailable') = (price_usd IS NULL)),
  CHECK ((total_supply IS NULL) = (supply_source IS NULL)),
  CHECK ((review_id IS NULL) = (circulating_supply IS NULL)),
  CHECK (circulating_supply IS NULL OR (total_supply IS NOT NULL AND circulating_supply <= total_supply))
);

CREATE TABLE asset.fiat_rates (                                 -- worker; hourly (ADR-0164)
  currency    text PRIMARY KEY CHECK (currency ~ '^[A-Z]{3}$'),
  rate        numeric NOT NULL CHECK (rate > 0),               -- units of the currency per US dollar
  observed_at timestamptz NOT NULL
);

-- Addresses whose balance is not circulating: burn addresses, lockers, vesting. A NULL token applies to every token
-- of the chain. Versioned: a change closes a row and adds one.
CREATE TABLE asset.supply_exclusions (                          -- console, audited
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_id       bigint,
  chain_no       smallint NOT NULL REFERENCES network.chains,
  address        types.address NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('burn', 'lock', 'vesting', 'treasury_locked')),
  source         text NOT NULL,
  evidence       text NOT NULL,
  starts_at      timestamptz NOT NULL DEFAULT now(),
  ends_at        timestamptz,
  set_by         uuid NOT NULL REFERENCES console.maintainers,
  FOREIGN KEY (token_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  CHECK (ends_at IS NULL OR starts_at < ends_at)
);
CREATE INDEX ON asset.supply_exclusions (token_id);
CREATE INDEX ON asset.supply_exclusions (chain_no, token_id) WHERE ends_at IS NULL;

-- A maintainer's check that a token's exclusions are complete. Without one, circulating supply is unavailable.
CREATE TABLE asset.supply_reviews (                             -- console, audited; append-only
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_id   bigint NOT NULL REFERENCES asset.tokens,
  evidence   text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  set_by     uuid NOT NULL REFERENCES console.maintainers,
  UNIQUE (id, token_id)
);
CREATE INDEX ON asset.supply_reviews (token_id, checked_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON asset.supply_reviews
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

ALTER TABLE asset.prices ADD FOREIGN KEY (review_id, token_id) REFERENCES asset.supply_reviews (id, token_id);
CREATE INDEX ON asset.prices (review_id, token_id);

CREATE TABLE asset.supply_snapshots (                           -- worker; hypertable, kept
  token_id     bigint NOT NULL REFERENCES asset.tokens,
  observed_at  timestamptz NOT NULL,
  block_number bigint NOT NULL,
  total_supply types.uint256 NOT NULL,
  excluded     types.uint256,                                 -- the excluded balances at the block
  circulating  types.uint256,                                 -- NULL is unavailable: no checked review
  review_id    bigint,                                       -- the review the exclusion set was taken under
  method       text NOT NULL CHECK (method IN ('erc20_total_supply', 'spl_mint_supply', 'token2022_supply',
                 'native_issuance')),
  inputs       types.doc NOT NULL DEFAULT '{}',               -- excluded addresses and their balances at the block
  PRIMARY KEY (token_id, observed_at),
  FOREIGN KEY (review_id, token_id) REFERENCES asset.supply_reviews (id, token_id),
  CHECK ((review_id IS NULL) = (circulating IS NULL)),
  CHECK ((excluded IS NULL) = (circulating IS NULL)),
  CHECK (circulating IS NULL OR circulating = total_supply - excluded)
);
CREATE INDEX ON asset.supply_snapshots (review_id);
SELECT create_hypertable('asset.supply_snapshots', by_range('observed_at', interval '30 days'));
ALTER TABLE asset.supply_snapshots SET (timescaledb.compress, timescaledb.compress_segmentby = 'token_id',
  timescaledb.compress_orderby = 'observed_at DESC');
SELECT add_compression_policy('asset.supply_snapshots', interval '60 days');
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE asset.supply_snapshots;
DROP TABLE asset.supply_reviews, asset.supply_exclusions, asset.fiat_rates, asset.prices,
  asset.list_entries, asset.risks, asset.tags, asset.anchors, asset.metadata, asset.tokens, asset.launchpads,
  asset.groups;
`,
  );
}

export default { up, down } satisfies Migration;
