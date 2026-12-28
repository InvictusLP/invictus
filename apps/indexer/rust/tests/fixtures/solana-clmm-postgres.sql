-- Disposable SQLx integration fixture, not a runtime migration.
-- Shared domains from 0001 (blob 0051a1161dac8c308697ae089657f53a5e261e68).
-- Swaps table and indexes from 0007 (blob f23631df7c2a40b5145c5ea9fb0416c834373ba7).
CREATE SCHEMA types;
CREATE SCHEMA market;
CREATE SCHEMA clmm_fixture;

CREATE DOMAIN types.uint256 AS numeric CHECK (VALUE >= 0 AND VALUE < 2::numeric ^ 256 AND VALUE = trunc(VALUE));
CREATE DOMAIN types.int256 AS numeric
  CHECK (VALUE >= -(2::numeric ^ 255) AND VALUE < 2::numeric ^ 255 AND VALUE = trunc(VALUE));
CREATE DOMAIN types.address AS bytea CHECK (octet_length(VALUE) IN (20, 32));   -- EVM 20, Solana 32
CREATE DOMAIN types.bytes32 AS bytea CHECK (octet_length(VALUE) = 32);
CREATE DOMAIN types.hash AS bytea CHECK (octet_length(VALUE) IN (32, 64));      -- EVM hash, Solana signature
CREATE DOMAIN types.ppb AS bigint CHECK (VALUE BETWEEN 0 AND 1000000000);       -- exact for 1e6 and 1e9 denominators

-- Minimum FK target and identity lookup; no TimescaleDB in this fixture.
CREATE TABLE market.pools (
  pool_id bigint NOT NULL,
  chain_no smallint NOT NULL,
  address types.address NOT NULL,
  PRIMARY KEY (pool_id, chain_no),
  UNIQUE (chain_no, address)
);

CREATE TABLE market.swaps (                                     -- indexer; 30 days
  chain_no       smallint NOT NULL,
  block_time     timestamptz NOT NULL,
  block_hash     types.bytes32 NOT NULL,
  tx_hash        types.hash NOT NULL,                         -- the signature on Solana
  event_ordinal  integer NOT NULL,                            -- within its transaction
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

CREATE TABLE clmm_fixture.checkpoint (
  chain_no smallint PRIMARY KEY,
  slot bigint NOT NULL,
  block_hash types.bytes32 NOT NULL
);
