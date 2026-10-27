import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Onchain positions of followed addresses, with no account (ADR-0102): latest values, ranges over their life, shares
// per bin, and onchain limit orders with their levels.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.positions (                                 -- indexer, worker
  position_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no       smallint NOT NULL,
  variant_id     smallint NOT NULL,
  position_model text NOT NULL,                               -- copied from the variant through the FK below
  pool_id        bigint NOT NULL,
  position_ref   bytea NOT NULL CHECK (octet_length(position_ref) BETWEEN 1 AND 32), -- NFT id, account, or owner
  owner          types.address NOT NULL,                      -- who it belongs to, also while it is staked
  operator       types.address,                               -- another address that may move it: a risk shown
  locked_until_at    timestamptz,                             -- no withdrawal before this time or block
  locked_until_block bigint,
  custody        text NOT NULL DEFAULT 'wallet' CHECK (custody IN ('wallet', 'incentive', 'locker')),
  incentive_id   bigint,
  range_lower    integer,                                     -- ticks or bin ids; NULL across every price
  range_upper    integer,
  liquidity      types.uint256,                               -- liquidity, or LP tokens held; NULL for bin shares
  state          types.doc NOT NULL DEFAULT '{}',             -- per model: fee checkpoints, locked and vested parts
  status         text NOT NULL CHECK (status IN ('open', 'closed')),
  opened_block   bigint,
  opened_at      timestamptz,
  closed_block   bigint,
  closed_at      timestamptz,
  block_number   bigint NOT NULL,                             -- state as of this block
  revision       bigint NOT NULL DEFAULT 0,
  UNIQUE (pool_id, position_ref),
  FOREIGN KEY (pool_id, chain_no, variant_id) REFERENCES market.pools (pool_id, chain_no, variant_id),
  FOREIGN KEY (variant_id, position_model) REFERENCES dex.variants (variant_id, position_model),
  FOREIGN KEY (incentive_id, pool_id) REFERENCES market.incentives (incentive_id, pool_id),
  CHECK ((range_lower IS NULL AND range_upper IS NULL) OR
    (range_lower IS NOT NULL AND range_upper IS NOT NULL AND range_lower < range_upper)),
  CHECK ((custody = 'incentive') = (incentive_id IS NOT NULL)),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CHECK (position_model <> 'bin_shares' OR liquidity IS NULL),
  CHECK (num_nonnulls(locked_until_at, locked_until_block) <= 1)
);
CREATE INDEX ON market.positions (incentive_id);
CREATE INDEX ON market.positions (owner, status);

CREATE TABLE market.position_values (                          -- worker; latest valuation (ADR-0180)
  position_id  bigint PRIMARY KEY REFERENCES market.positions,
  block_number bigint NOT NULL,
  amount0      types.uint256,                                 -- what a withdrawal would pay now
  amount1      types.uint256,
  fees0        types.uint256,                                 -- uncollected; NULL where fees accrue in reserves
  fees1        types.uint256,
  rewards      types.doc NOT NULL DEFAULT '{}',               -- per reward token: earned and unclaimed
  value_usd    numeric,
  fees_usd     numeric,
  value_state  text NOT NULL CHECK (value_state IN ('exact', 'stale', 'unavailable', 'disputed')),
  method       text NOT NULL CHECK (method IN ('formula', 'simulation')), -- simulation for hooks returning a delta
  in_range     boolean,                                       -- NULL across every price
  gaps         types.doc NOT NULL DEFAULT '{}',
  as_of        timestamptz NOT NULL,
  revision     bigint NOT NULL DEFAULT 0,
  CHECK ((value_state = 'unavailable') = (value_usd IS NULL))
);

CREATE TABLE market.position_ranges (                           -- indexer, worker; append-only, kept
  position_id  bigint REFERENCES market.positions,
  from_block   bigint,
  range_lower  integer,                                       -- ticks or bin ids; NULL across every price
  range_upper  integer,
  cause        text NOT NULL CHECK (cause IN ('open', 'resize', 'rebalance', 'modify')),
  occurred_at  timestamptz NOT NULL,
  PRIMARY KEY (position_id, from_block),
  CHECK ((range_lower IS NULL AND range_upper IS NULL) OR
    (range_lower IS NOT NULL AND range_upper IS NOT NULL AND range_lower < range_upper))
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON market.position_ranges
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE market.position_bins (                             -- indexer, worker; shares per owner and bin
  position_id bigint REFERENCES market.positions,
  bin_id      integer,
  shares      types.uint256 NOT NULL,
  PRIMARY KEY (position_id, bin_id)
);

CREATE TABLE market.limit_orders (                              -- indexer, worker; onchain resting orders, no account
  limit_order_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no          smallint NOT NULL,
  variant_id        smallint NOT NULL,
  pool_id           bigint NOT NULL,
  order_ref         bytea NOT NULL CHECK (octet_length(order_ref) BETWEEN 1 AND 32), -- account, hook order id, NFT
  owner             types.address NOT NULL,
  sell_token_id     bigint NOT NULL,
  buy_token_id      bigint NOT NULL,
  amount_placed     types.uint256 NOT NULL,                   -- what was put in, in the sell token
  amount_unfilled   types.uint256 NOT NULL,                   -- still waiting: counted in the portfolio
  amount_filled_out types.uint256 NOT NULL DEFAULT 0,         -- received in the buy token, claimed or not
  amount_claimed    types.uint256 NOT NULL DEFAULT 0,
  level_lower       integer NOT NULL,                         -- the bins or ticks it rests on
  level_upper       integer NOT NULL,
  status            text NOT NULL CHECK (status IN ('open', 'partially_filled', 'filled', 'cancelled', 'closed')),
  state             types.doc NOT NULL DEFAULT '{}',
  opened_block      bigint,
  opened_at         timestamptz,
  closed_block      bigint,
  closed_at         timestamptz,
  block_number      bigint NOT NULL,
  revision          bigint NOT NULL DEFAULT 0,
  UNIQUE (pool_id, order_ref),
  FOREIGN KEY (pool_id, chain_no, variant_id) REFERENCES market.pools (pool_id, chain_no, variant_id),
  FOREIGN KEY (sell_token_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  FOREIGN KEY (buy_token_id, chain_no) REFERENCES asset.tokens (token_id, chain_no),
  CHECK (sell_token_id <> buy_token_id),
  CHECK (level_lower <= level_upper),
  CHECK (amount_unfilled <= amount_placed),
  CHECK (amount_claimed <= amount_filled_out),
  CHECK ((status IN ('cancelled', 'closed')) = (closed_at IS NOT NULL))
);
CREATE INDEX ON market.limit_orders (buy_token_id, chain_no);
CREATE INDEX ON market.limit_orders (sell_token_id, chain_no);
CREATE INDEX ON market.limit_orders (owner, status);

CREATE TABLE market.limit_order_levels (                        -- indexer; one row per bin or tick an order rests on
  limit_order_id bigint REFERENCES market.limit_orders,
  level          integer,
  amount         types.uint256 NOT NULL,                       -- placed at this level, in the sell token
  unfilled       types.uint256 NOT NULL,
  PRIMARY KEY (limit_order_id, level),
  CHECK (unfilled <= amount)
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE market.limit_order_levels, market.limit_orders, market.position_bins, market.position_ranges,
  market.position_values, market.positions;
`,
  );
}

export default { up, down } satisfies Migration;
