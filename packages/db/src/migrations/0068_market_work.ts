import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE asset.usd_observations (
  token_id bigint REFERENCES asset.tokens,
  observed_at timestamptz,
  valid_until timestamptz NOT NULL,
  price_usd numeric NOT NULL CHECK (price_usd > 0 AND price_usd < 'Infinity'),
  source text NOT NULL CHECK (source IN ('chainlink','routes')),
  -- A high-degree quote may touch many thousands of pools. Advance one page at a time.
  after_pool bigint CHECK (after_pool>=0),
  PRIMARY KEY (token_id,observed_at),
  CHECK (valid_until>observed_at)
);
-- The retention pass removes a page of expired observations in time order.
CREATE INDEX ON asset.usd_observations (valid_until,token_id);
CREATE INDEX ON asset.usd_observations (observed_at,token_id) WHERE after_pool IS NOT NULL;
GRANT UPDATE (after_pool) ON asset.usd_observations TO worker;
GRANT SELECT ON asset.usd_observations TO indexer,worker;
GRANT INSERT,DELETE ON asset.usd_observations TO worker;

-- A rollback can delete the pool. Keep the membership until the worker subtracts it from the directory.
CREATE TABLE market.pool_due (
  pool_id bigint PRIMARY KEY,
  chain_no smallint NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
  price_at timestamptz DEFAULT now(),
  window_at timestamptz DEFAULT now(),
  card_at timestamptz DEFAULT now(),
  balance_at timestamptz,
  trade_block bigint,
  balance_block bigint,
  -- Preserve the two identities until the last route through a deleted pool has been repriced.
  token0_id bigint NOT NULL,
  token1_id bigint NOT NULL CHECK (token1_id<>token0_id),
  membership types.doc
);
-- A quote fan-out seeks past its last acknowledged pool on both sides.
CREATE INDEX ON market.pool_due (token0_id,pool_id);
CREATE INDEX ON market.pool_due (token1_id,pool_id);
-- Due-page scans take the earliest deadline, breaking ties by pool.
CREATE INDEX ON market.pool_due (chain_no,window_at,pool_id) WHERE window_at IS NOT NULL;
CREATE INDEX ON market.pool_due (chain_no,price_at,pool_id) WHERE price_at IS NOT NULL;
CREATE INDEX ON market.pool_due (chain_no,card_at,pool_id) WHERE card_at IS NOT NULL;
CREATE INDEX ON market.pool_due (chain_no,balance_at,pool_id) WHERE trade_block IS NOT NULL;
-- Find balance samples invalidated by a rewind, even for otherwise untouched pools.
CREATE INDEX ON market.pool_due (chain_no,balance_block) WHERE balance_block IS NOT NULL;
GRANT SELECT ON market.pool_due TO indexer,worker;
GRANT UPDATE (window_at,balance_at,balance_block,trade_block) ON market.pool_due TO indexer;
GRANT UPDATE (price_at,card_at,membership) ON market.pool_due TO worker;

-- An acknowledgement may never race the change it acknowledges. Invalidation shares the
-- input transaction, including when a pool is removed by rollback. NOTIFY is only a wakeup.
CREATE FUNCTION market.invalidate_pool() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path=pg_catalog,pg_temp AS $$
DECLARE id bigint; chain smallint;
BEGIN
  IF TG_TABLE_NAME='pools' THEN
    IF TG_OP='DELETE' THEN id:=OLD.pool_id; chain:=OLD.chain_no;
    ELSE id:=NEW.pool_id; chain:=NEW.chain_no; END IF;
    INSERT INTO market.pool_due AS q(pool_id,chain_no,token0_id,token1_id) VALUES(id,chain,
      coalesce(NEW.token0_id,OLD.token0_id),coalesce(NEW.token1_id,OLD.token1_id))
      ON CONFLICT(pool_id) DO UPDATE SET revision=q.revision+1,price_at=now(),card_at=now(),
        window_at=now(),token0_id=excluded.token0_id,token1_id=excluded.token1_id;
  ELSIF TG_TABLE_NAME='pool_windows' THEN
    UPDATE market.pool_due SET revision=revision+1,card_at=now() WHERE pool_id=NEW.pool_id;
  ELSIF TG_TABLE_NAME='pairs' THEN
    UPDATE market.pool_due q SET revision=q.revision+1,card_at=now(),window_at=now()
      FROM market.pools p WHERE p.pair_id=NEW.pair_id AND p.pool_id=q.pool_id;
  ELSIF TG_TABLE_NAME='pool_state' THEN
    UPDATE market.pool_due SET revision=revision+1,price_at=now(),window_at=now(),card_at=now()
      WHERE pool_id=coalesce(NEW.pool_id,OLD.pool_id);
  ELSIF TG_TABLE_NAME='prices' AND (to_jsonb(NEW)->'routes'->>'source')='chainlink' THEN
    -- The feed cursor pages these pools. Expiration is scheduled on the same pages.
    PERFORM pg_notify('market_prices',NEW.token_id::text);
    RETURN NULL;
  ELSE
    -- A changed intermediate can affect a two-hop price. Unchanged observations
    -- never fire this trigger, so a second pass converges without propagation loops.
    UPDATE market.pool_due q SET revision=q.revision+1,price_at=now(),
      window_at=now(),card_at=now()
    FROM market.pools p WHERE (p.token0_id=coalesce(NEW.token_id,OLD.token_id) OR p.token1_id=coalesce(NEW.token_id,OLD.token_id)) AND p.pool_id=q.pool_id;
  END IF;
  IF TG_TABLE_NAME='prices' THEN
    PERFORM pg_notify('market_prices',NEW.token_id::text);
  END IF;
  PERFORM pg_notify('market_due','');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION market.invalidate_pool() FROM PUBLIC;
-- The worker acknowledges a priced pool by moving price_at past now. Its windows are due then, but the
-- worker holds no grant on window_at.
CREATE FUNCTION market.wake_window() RETURNS trigger LANGUAGE plpgsql
  SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  NEW.window_at:=now();
  RETURN NEW;
END $$;
CREATE TRIGGER priced BEFORE UPDATE OF price_at ON market.pool_due FOR EACH ROW
  WHEN (NEW.price_at IS NULL OR NEW.price_at>now()) EXECUTE FUNCTION market.wake_window();
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE OR DELETE ON market.pools
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE OR DELETE ON market.pool_state
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE ON market.pool_windows
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER UPDATE OF quote_token_id ON market.pairs
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE OR DELETE ON asset.anchors
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE ON asset.prices
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
CREATE TRIGGER market_dirty AFTER UPDATE OF decimals,group_id,equivalent_id,launchpad_id,created_on_chain_at ON asset.tokens
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
INSERT INTO market.pool_due(pool_id,chain_no,token0_id,token1_id)
  SELECT pool_id,chain_no,token0_id,token1_id FROM market.pools ON CONFLICT DO NOTHING;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TRIGGER market_dirty ON asset.tokens;
DROP TRIGGER market_dirty ON asset.prices;
DROP TRIGGER market_dirty ON asset.anchors;
DROP TRIGGER market_dirty ON market.pairs;
DROP TRIGGER market_dirty ON market.pool_windows;
DROP TRIGGER market_dirty ON market.pool_state;
DROP TRIGGER market_dirty ON market.pools;
DROP FUNCTION market.invalidate_pool();
DROP TABLE market.pool_due,asset.usd_observations;
DROP FUNCTION market.wake_window();
`,
  );
}

export default { up, down } satisfies Migration;
