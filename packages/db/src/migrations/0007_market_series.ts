import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Hypertables: swaps and position events (raw, 30 days), candles (ADR-0097), daily rows (ADR-0098). No foreign key
// points at a hypertable. An event's identity is (chain, block hash, tx hash, ordinal in its transaction) (ADR-0184);
// its order is (block, tx index, event index) as read. No 1 s candle is stored: seconds are built on read from swaps,
// and 4 h from 1 h; no weekly candle. Chunks follow rows per day; compression starts past the reorg window.
const CANDLE_COLUMNS = `
  basis            text NOT NULL CHECK (basis IN ('swap', 'provider')),
  coverage         text NOT NULL CHECK (coverage IN ('complete', 'partial')),
  open             numeric NOT NULL,                           -- token1 per token0, decimal-adjusted
  high             numeric NOT NULL,
  low              numeric NOT NULL,
  close            numeric NOT NULL,
  volume0          types.uint256 NOT NULL,
  volume1          types.uint256 NOT NULL,
  volume_usd       numeric,
  token0_open_usd  numeric,                                    -- each swap valued in USD at its own moment
  token0_high_usd  numeric,
  token0_low_usd   numeric,
  token0_close_usd numeric,
  token1_open_usd  numeric,                                    -- so either side can be the base
  token1_high_usd  numeric,
  token1_low_usd   numeric,
  token1_close_usd numeric,
  usd_coverage     text NOT NULL CHECK (usd_coverage IN ('complete', 'partial', 'none')), -- none: no USD figure
  trades           integer NOT NULL CHECK (trades > 0),        -- a bucket with no trade has no row
  PRIMARY KEY (pool_id, resolution, bucket),
  CHECK ((usd_coverage = 'none') = (token0_close_usd IS NULL)),
  CHECK ((token0_close_usd IS NULL) = (token1_close_usd IS NULL))`;

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.swaps (                                     -- indexer; 30 days
  chain_no       smallint NOT NULL,
  block_time     timestamptz NOT NULL,
  block_hash     types.bytes32 NOT NULL,
  tx_hash        types.hash NOT NULL,                         -- the signature on Solana
  event_ordinal  integer NOT NULL,                            -- within its transaction (ADR-0184)
  block_number   bigint NOT NULL,
  tx_index       integer NOT NULL,                            -- order in the block, as read
  event_index    integer NOT NULL,
  pool_id        bigint NOT NULL,
  amount0        types.int256 NOT NULL,                       -- signed from the pool's view
  amount1        types.int256 NOT NULL,
  sqrt_price     types.uint256,                               -- after the swap: tick and ranged
  tick           integer,
  liquidity      types.uint256,
  active_bin_id  integer,
  reserve0       types.uint256,
  reserve1       types.uint256,
  fee_ppb        types.ppb,                                   -- when the event carries it
  sender         types.address,                               -- counts traders; never sent to a client
  decoder_rev    smallint NOT NULL,
  PRIMARY KEY (chain_no, block_time, block_hash, tx_hash, event_ordinal),
  FOREIGN KEY (pool_id, chain_no) REFERENCES market.pools (pool_id, chain_no)
);
CREATE INDEX ON market.swaps (pool_id, block_time DESC);
CREATE INDEX ON market.swaps (chain_no, block_number, tx_index, event_index);

CREATE TABLE market.position_events (                           -- indexer; 30 days; tracked owners and hot pools
  chain_no        smallint NOT NULL,
  block_time      timestamptz NOT NULL,
  block_hash      types.bytes32 NOT NULL,
  tx_hash         types.hash NOT NULL,
  event_ordinal   integer NOT NULL,
  seq             smallint NOT NULL DEFAULT 0,                -- one row per bin of a bin event
  block_number    bigint NOT NULL,
  tx_index        integer NOT NULL,
  event_index     integer NOT NULL,
  pool_id         bigint,                                    -- learnt after the first transfer when unknown
  deployment_id   integer NOT NULL,
  position_ref    bytea NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('mint', 'increase', 'decrease', 'collect', 'transfer', 'stake',
                    'unstake', 'reward', 'lock', 'vest', 'resize', 'rebalance', 'operator', 'close',
                    'order_place', 'order_fill', 'order_cancel', 'order_close')),
  range_lower     integer,
  range_upper     integer,
  bin_id          integer,
  liquidity_delta types.int256,
  amount0         types.uint256,
  amount1         types.uint256,
  from_owner      types.address,
  to_owner        types.address,
  decoder_rev     smallint NOT NULL,
  PRIMARY KEY (chain_no, block_time, block_hash, tx_hash, event_ordinal, seq),
  FOREIGN KEY (deployment_id, chain_no) REFERENCES dex.deployments (deployment_id, chain_no),
  FOREIGN KEY (pool_id, chain_no, deployment_id) REFERENCES market.pools (pool_id, chain_no, deployment_id)
);
CREATE INDEX ON market.position_events (deployment_id, position_ref, block_time);
CREATE INDEX ON market.position_events (to_owner, block_time) WHERE kind = 'transfer';
CREATE INDEX ON market.position_events (pool_id, block_time DESC);

CREATE TABLE market.candles_ltf (                               -- indexer; 1m to 30m; 7 days
  pool_id    bigint NOT NULL REFERENCES market.pools,
  resolution text NOT NULL CHECK (resolution IN ('1m', '5m', '15m', '30m')),
  bucket     timestamptz NOT NULL,${CANDLE_COLUMNS}
);

CREATE TABLE market.candles_htf (                               -- indexer, worker; 1h and 1d; kept
  pool_id    bigint NOT NULL REFERENCES market.pools,
  resolution text NOT NULL CHECK (resolution IN ('1h', '1d')),
  bucket     timestamptz NOT NULL,${CANDLE_COLUMNS}
);

CREATE TABLE market.candle_coverage (                           -- a bucket inside without a row had no trade
  pool_id    bigint REFERENCES market.pools,
  resolution text CHECK (resolution IN ('1m', '5m', '15m', '30m', '1h', '1d')),
  starts_at  timestamptz,
  ends_at    timestamptz NOT NULL,
  basis      text NOT NULL CHECK (basis IN ('swap', 'provider')),
  PRIMARY KEY (pool_id, resolution, starts_at),
  CHECK (starts_at < ends_at)
);

CREATE TABLE market.pool_days (                                 -- worker, at each day-boundary block; kept
  pool_id        bigint NOT NULL REFERENCES market.pools,
  day            timestamptz NOT NULL,
  tvl_usd        numeric,
  volume_usd     numeric,
  fees_usd       numeric,
  fee_apr        numeric,
  volatility_pct numeric,                                     -- realized, from hourly prices (FR-026)
  active_tvl_usd numeric,
  in_range_share numeric CHECK (in_range_share BETWEEN 0 AND 1), -- for range estimates (FR-027)
  PRIMARY KEY (pool_id, day)
);

CREATE TABLE market.position_days (                             -- worker; one snapshot per day-boundary block; kept
  position_id    bigint NOT NULL REFERENCES market.positions,
  day            timestamptz NOT NULL,
  block_number   bigint NOT NULL,
  amount0        types.uint256,
  amount1        types.uint256,
  fees0          types.uint256,
  fees1          types.uint256,
  value_usd      numeric,
  fees_usd       numeric,
  in_range_share numeric CHECK (in_range_share BETWEEN 0 AND 1),
  PRIMARY KEY (position_id, day)
);

SELECT create_hypertable('market.swaps', by_range('block_time', interval '1 day'));
SELECT create_hypertable('market.position_events', by_range('block_time', interval '1 day'));
SELECT create_hypertable('market.candles_ltf', by_range('bucket', interval '1 day'));
SELECT create_hypertable('market.candles_htf', by_range('bucket', interval '30 days'));
SELECT create_hypertable('market.pool_days', by_range('day', interval '180 days'));
SELECT create_hypertable('market.position_days', by_range('day', interval '180 days'));

ALTER TABLE market.swaps SET (timescaledb.compress, timescaledb.compress_segmentby = 'pool_id',
  timescaledb.compress_orderby = 'block_time DESC');
ALTER TABLE market.position_events SET (timescaledb.compress, timescaledb.compress_segmentby = 'deployment_id',
  timescaledb.compress_orderby = 'block_time DESC');
ALTER TABLE market.candles_ltf SET (timescaledb.compress, timescaledb.compress_segmentby = 'pool_id',
  timescaledb.compress_orderby = 'resolution, bucket DESC');
ALTER TABLE market.candles_htf SET (timescaledb.compress, timescaledb.compress_segmentby = 'pool_id',
  timescaledb.compress_orderby = 'resolution, bucket DESC');
ALTER TABLE market.pool_days SET (timescaledb.compress, timescaledb.compress_segmentby = 'pool_id',
  timescaledb.compress_orderby = 'day DESC');
ALTER TABLE market.position_days SET (timescaledb.compress, timescaledb.compress_segmentby = 'position_id',
  timescaledb.compress_orderby = 'day DESC');

SELECT add_compression_policy('market.swaps', interval '2 days');
SELECT add_compression_policy('market.position_events', interval '2 days');
SELECT add_compression_policy('market.candles_ltf', interval '2 days');
SELECT add_compression_policy('market.candles_htf', interval '60 days');
SELECT add_compression_policy('market.pool_days', interval '360 days');
SELECT add_compression_policy('market.position_days', interval '360 days');

-- Raw events 30 days on self-hosted Timescale (owner, 2026-10-26); lower-timeframe candles 7 days (ADR-0097).
SELECT add_retention_policy('market.swaps', interval '30 days');
SELECT add_retention_policy('market.position_events', interval '30 days');
SELECT add_retention_policy('market.candles_ltf', interval '7 days');
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE market.position_days;
DROP TABLE market.pool_days;
DROP TABLE market.candle_coverage;
DROP TABLE market.candles_htf;
DROP TABLE market.candles_ltf;
DROP TABLE market.position_events;
DROP TABLE market.swaps;
`,
  );
}

export default { up, down } satisfies Migration;
