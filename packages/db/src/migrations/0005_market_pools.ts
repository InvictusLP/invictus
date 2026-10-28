import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Pairs with their locked orientation (ADR-0104), pools of every family, incentives, state, depth, risks, and the read
// models of the list: cards, windows and directory counts (ADR-0101, ADR-0103).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.pairs (                                     -- worker; members are tokens with no equivalent
  pair_id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no         smallint NOT NULL,
  token_a_id       bigint NOT NULL,
  token_b_id       bigint NOT NULL,
  quote_token_id   bigint NOT NULL,                           -- locked once; changed only through orientation_changes
  reason           text NOT NULL CHECK (reason IN ('same_asset', 'anchor_tier', 'anchor_rank', 'usd_reachability',
                     'usd_hop_distance', 'verified_liquidity', 'active_pool_count', 'address_order')),
  confidence       text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  registry_version integer NOT NULL,
  decided_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_no, token_a_id, token_b_id),
  FOREIGN KEY (token_a_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  FOREIGN KEY (token_b_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  CHECK (token_a_id < token_b_id),
  CHECK (quote_token_id IN (token_a_id, token_b_id))
);
CREATE INDEX ON market.pairs (token_a_id, chain_no);
CREATE INDEX ON market.pairs (token_b_id, chain_no);

-- v3 WETH/USDC and v4 ETH/USDC share one pair: a member with an equivalent is refused.
CREATE FUNCTION market.check_pair_members() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM asset.tokens WHERE token_id IN (NEW.token_a_id, NEW.token_b_id)
      AND equivalent_id IS NOT NULL) THEN
    RAISE EXCEPTION 'pair member has an equivalent: pair its equivalent instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER pair_members AFTER INSERT OR UPDATE ON market.pairs
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION market.check_pair_members();

CREATE TABLE market.orientation_changes (                       -- worker; append-only; a flip after a registry change
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pair_id          bigint NOT NULL REFERENCES market.pairs,
  old_quote_id     bigint NOT NULL,
  new_quote_id     bigint NOT NULL,
  registry_version integer NOT NULL,
  changed_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON market.orientation_changes (pair_id);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON market.orientation_changes
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE market.pools (                                     -- indexer, from creation events (ADR-0101)
  pool_id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no        smallint NOT NULL,
  variant_id      smallint NOT NULL,
  family          text NOT NULL,                              -- copied from the variant through the FK below
  pool_model      text NOT NULL,
  deployment_id   integer NOT NULL,
  pool_ref        bytea NOT NULL,                             -- contract address, singleton pool id, or account
  pool_ref_hex    text GENERATED ALWAYS AS (encode(pool_ref, 'hex')) STORED, -- partial search by reference
  pair_id         bigint NOT NULL REFERENCES market.pairs,
  token0_id       bigint NOT NULL,                            -- the protocol's own order; native is the native token
  token1_id       bigint NOT NULL,
  fee_kind        text NOT NULL CHECK (fee_kind IN ('fixed', 'mutable', 'dynamic', 'scheduled')),
  fee_ppb         types.ppb,                                  -- fixed fee, or the base; the current one is in pool_state
  tick_spacing    integer CHECK (tick_spacing > 0),
  bin_step        integer CHECK (bin_step > 0),               -- basis points
  hook_id         bigint,
  params          types.doc NOT NULL DEFAULT '{}',            -- per variant: stable curve, fee split, fee scheduler
  created_block   bigint,
  created_on_chain_at timestamptz,                            -- pool age (FR-002)
  trading_starts_at    timestamptz,                           -- activation by time; NULL when open from creation
  trading_starts_block bigint,                                -- activation by block or slot
  status          text NOT NULL DEFAULT 'discovered'
                    CHECK (status IN ('discovered', 'verified', 'quarantined', 'disabled')),
  status_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deployment_id, pool_ref),
  UNIQUE (pool_id, chain_no),                                 -- target of swaps' same-chain FK
  UNIQUE (pool_id, chain_no, deployment_id),                  -- target of position events' composite FK
  UNIQUE (pool_id, chain_no, variant_id),                     -- target of positions' composite FK
  FOREIGN KEY (deployment_id, chain_no, variant_id) REFERENCES dex.deployments (deployment_id, chain_no, variant_id),
  FOREIGN KEY (hook_id, deployment_id) REFERENCES dex.hooks (hook_id, deployment_id),
  FOREIGN KEY (variant_id, family, pool_model) REFERENCES dex.variants (variant_id, family, pool_model),
  FOREIGN KEY (token0_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  FOREIGN KEY (token1_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  CHECK (token0_id <> token1_id),
  CHECK (octet_length(pool_ref) = CASE pool_model WHEN 'contract' THEN 20 ELSE 32 END),
  CHECK (CASE family
    WHEN 'reserve' THEN tick_spacing IS NULL AND bin_step IS NULL
    WHEN 'tick'    THEN tick_spacing IS NOT NULL AND bin_step IS NULL
    WHEN 'bin'     THEN bin_step IS NOT NULL AND tick_spacing IS NULL
    WHEN 'ranged'  THEN tick_spacing IS NULL AND bin_step IS NULL
  END),
  CHECK (fee_kind = 'dynamic' OR fee_ppb IS NOT NULL),
  CHECK (num_nonnulls(trading_starts_at, trading_starts_block) <= 1),
  CHECK ((status IN ('quarantined', 'disabled')) = (status_reason IS NOT NULL))
);
CREATE INDEX ON market.pools (hook_id);
CREATE INDEX ON market.pools (pair_id);
CREATE INDEX ON market.pools (token0_id);                      -- the token page (FR-010)
CREATE INDEX ON market.pools (token1_id);
CREATE INDEX ON market.pools (pool_ref);                        -- a pool's address or id on any chain
CREATE INDEX ON market.pools USING gin (pool_ref_hex gin_trgm_ops);

-- {token0, token1} resolved through equivalent_id must be the pair's members.
CREATE FUNCTION market.check_pool_pair() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE a bigint; b bigint;
BEGIN
  SELECT least(x, y), greatest(x, y) INTO a, b FROM
    (SELECT coalesce(t0.equivalent_id, t0.token_id) x, coalesce(t1.equivalent_id, t1.token_id) y
       FROM asset.tokens t0, asset.tokens t1 WHERE t0.token_id = NEW.token0_id AND t1.token_id = NEW.token1_id) r;
  IF NOT EXISTS (SELECT 1 FROM market.pairs WHERE pair_id = NEW.pair_id AND token_a_id = a AND token_b_id = b) THEN
    RAISE EXCEPTION 'pool tokens do not resolve to the pair' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER pool_pair AFTER INSERT OR UPDATE ON market.pools
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION market.check_pool_pair();

-- A pool's resolved tokens must keep matching its pair after pair updates too.
CREATE FUNCTION market.guard_pair_members() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM market.pools WHERE pair_id = OLD.pair_id) THEN
    RAISE EXCEPTION 'cannot change members of a pair referenced by a pool' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_pair_members BEFORE UPDATE OF token_a_id, token_b_id ON market.pairs
  FOR EACH ROW WHEN (OLD.token_a_id IS DISTINCT FROM NEW.token_a_id OR OLD.token_b_id IS DISTINCT FROM NEW.token_b_id)
  EXECUTE FUNCTION market.guard_pair_members();

CREATE TABLE market.incentives (                                -- indexer, worker (FR-055): gauges, farms, rewards
  incentive_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pool_id         bigint NOT NULL REFERENCES market.pools,
  kind            text NOT NULL CHECK (kind IN ('gauge', 'farm', 'reward_slot')),
  incentive_ref   bytea NOT NULL,                             -- gauge address, farm pool id, reward account
  reward_token_id bigint REFERENCES asset.tokens,
  takes_fees      boolean NOT NULL,                           -- staked Slipstream earns no trading fees
  starts_at       timestamptz,
  ends_at         timestamptz,
  UNIQUE (pool_id, kind, incentive_ref),
  UNIQUE (incentive_id, pool_id)                              -- target of positions' same-pool FK
);
CREATE INDEX ON market.incentives (reward_token_id);

CREATE TABLE market.pool_state (                                -- indexer; latest per pool
  pool_id       bigint PRIMARY KEY REFERENCES market.pools,
  block_number  bigint NOT NULL,
  block_time    timestamptz NOT NULL,
  reserve0      types.uint256,                                -- every family: what the pool holds
  reserve1      types.uint256,
  sqrt_price    types.uint256,                                -- as the protocol stores it; Q format in the traits
  tick          integer,
  liquidity     types.uint256,
  active_bin_id integer,
  fee_ppb       types.ppb,                                    -- the fee now, for every fee kind
  extra         types.doc NOT NULL DEFAULT '{}',              -- per family: fee growth, kLast, volatility, ...
  revision      bigint NOT NULL DEFAULT 0
) WITH (fillfactor = 50);

CREATE TABLE market.pool_depth (                                -- indexer; latest distribution (FR-023)
  pool_id      bigint PRIMARY KEY REFERENCES market.pools,
  grid         text NOT NULL CHECK (grid IN ('ticks', 'bins')),
  active_id    integer,                                       -- the active bin id or tick
  block_number bigint NOT NULL,
  points       jsonb NOT NULL CHECK (jsonb_typeof(points) = 'array' AND pg_column_size(points) <= 262144),
  revision     bigint NOT NULL DEFAULT 0
);

CREATE TABLE market.pool_risks (                                -- worker; pool-level checks (GAP-095)
  pool_id              bigint PRIMARY KEY REFERENCES market.pools,
  source               text NOT NULL,
  locked_liquidity_pct numeric CHECK (locked_liquidity_pct BETWEEN 0 AND 100),
  findings             types.doc NOT NULL DEFAULT '{}',
  checked_at           timestamptz NOT NULL
);

CREATE TABLE market.pool_cards (                                -- worker; the read model of lists and search, rebuilt
  pool_id           bigint PRIMARY KEY REFERENCES market.pools,
  chain_no          smallint NOT NULL,
  protocol_id       smallint NOT NULL,
  variant_id        smallint NOT NULL,
  base_token_id     bigint NOT NULL,
  quote_token_id    bigint NOT NULL,
  fee_ppb           types.ppb,
  spacing           integer,                                  -- tick spacing or bin step
  launchpad_id      smallint,
  has_hook          boolean NOT NULL,
  tags              text[] NOT NULL DEFAULT '{}' CHECK (tags <@ ARRAY['new', 'dynamic-fee', 'rwa']),
  pool_created_at   timestamptz,
  token_created_at  timestamptz,
  price_usd         numeric,                                  -- NULL is unavailable, with its reason in gaps
  market_cap_usd    numeric,
  fdv_usd           numeric,
  circulating_pct   numeric,
  tvl_usd           numeric,
  volume_1h_usd     numeric,
  fee_apr_1d        numeric,
  liquidity         text NOT NULL CHECK (liquidity IN ('active', 'none')),
  trading_starts_at timestamptz,                              -- a pool not yet open is never offered for deposit
  gaps              types.doc NOT NULL DEFAULT '{}',          -- field: reason, for every NULL figure
  sources           types.doc NOT NULL DEFAULT '{}',          -- field: method, provider, exclusion set (ADR-0177)
  as_of             timestamptz NOT NULL
);
CREATE INDEX ON market.pool_cards (chain_no, tvl_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_cards (chain_no, market_cap_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_cards (chain_no, fdv_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_cards (chain_no, price_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_cards (chain_no, pool_created_at DESC, pool_id);
CREATE INDEX ON market.pool_cards (base_token_id, tvl_usd DESC NULLS LAST);  -- a token's pools by liquidity
CREATE INDEX ON market.pool_cards USING gin (tags);

CREATE TABLE market.pool_windows (                              -- worker; one row per pool and window (FR-001-FR-004)
  pool_id          bigint REFERENCES market.pools,
  timeframe        text CHECK (timeframe IN ('5m', '15m', '30m', '1h', '4h', '1d')),
  chain_no         smallint NOT NULL,                         -- copied for filtering without a join
  price_change_pct numeric,
  volume_usd       numeric,                                   -- this window and the one before it
  volume_prev_usd  numeric,
  fees_usd         numeric,
  fees_prev_usd    numeric,
  tvl_usd          numeric,
  tvl_prev_usd     numeric,
  fee_apr          numeric,
  fee_apr_prev     numeric,
  swaps            integer,
  buys             integer,
  net_flow_usd     numeric,
  traders_low      integer,                                   -- distinct traders are a range (ADR-0103)
  traders_high     integer,
  volatility_pct   numeric,                                   -- spread of the price over the window (FR-026)
  active_tvl_usd   numeric,                                   -- liquidity within 2% of the price
  trending_score   numeric,                                   -- the Trending tab's order (FR-002)
  trend            numeric[] CHECK (array_length(trend, 1) = 24),
  gaps             types.doc NOT NULL DEFAULT '{}',
  sources          types.doc NOT NULL DEFAULT '{}',
  block_number     bigint NOT NULL,
  as_of            timestamptz NOT NULL,
  PRIMARY KEY (pool_id, timeframe),
  CHECK (traders_low <= traders_high)
);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, volume_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, fees_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, fee_apr DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, tvl_usd DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, price_change_pct DESC NULLS LAST, pool_id);
CREATE INDEX ON market.pool_windows (timeframe, chain_no, trending_score DESC NULLS LAST, pool_id);

CREATE TABLE market.directory_counts (                          -- worker; totals and facets, never counted per request
  chain_no   smallint REFERENCES network.chains,                -- NULL for all chains (FR-004)
  tab        text NOT NULL CHECK (tab IN ('all', 'top', 'trending', 'new')),
  total      integer NOT NULL CHECK (total >= 0),
  facets     types.doc NOT NULL,                              -- per protocol, variant, launchpad, tag, hooked
  as_of      timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (chain_no, tab)                   -- a key with NULL for all chains
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE market.directory_counts, market.pool_windows, market.pool_cards, market.pool_risks, market.pool_depth,
  market.pool_state, market.incentives, market.pools, market.orientation_changes, market.pairs;
DROP FUNCTION market.guard_pair_members(), market.check_pool_pair(), market.check_pair_members();
`,
  );
}

export default { up, down } satisfies Migration;
