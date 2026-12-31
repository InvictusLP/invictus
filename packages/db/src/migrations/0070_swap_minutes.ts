import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The indexer and the worker lock pool_due before prices in one transaction and after them in another, so no order is
// safe. Take every table in use at once, and let go of all of them when one is busy.
const lock = (tables: string) => `
DO $$
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      PERFORM set_config('lock_timeout','100ms',true);
      ${tables}
      PERFORM set_config('lock_timeout','10s',true);
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
  RAISE lock_not_available USING MESSAGE='the market tables stayed busy';
END $$;
`;

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
-- Only tokens with a usable price enter the worker's slow supply sampling loop.
CREATE TABLE asset.supply_due (
  token_id bigint PRIMARY KEY,
  chain_no smallint NOT NULL,
  next_at timestamptz DEFAULT now(),
  after_pool bigint CHECK (after_pool>=0),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision>=0),
  block_number bigint CHECK (block_number>=0),
  observed_at timestamptz,
  valid_until timestamptz,
  CHECK ((block_number IS NULL)=(observed_at IS NULL)),
  CHECK ((observed_at IS NULL)=(valid_until IS NULL)),
  CHECK (valid_until>observed_at)
);
-- Copy before locking any table in use, so prices and tokens stay readable and writable meanwhile.
INSERT INTO asset.supply_due(token_id,chain_no)
  SELECT token_id,chain_no FROM asset.prices JOIN asset.tokens USING(token_id)
  WHERE state='exact' AND address IS NOT NULL AND equivalent_id IS NULL;
-- One batch per chain, oldest sample first.
CREATE INDEX ON asset.supply_due(chain_no,next_at,token_id);
-- Supply changes wake cards in pages, without disturbing the price or window deadlines.
CREATE INDEX ON asset.supply_due(chain_no,observed_at,token_id) WHERE after_pool IS NOT NULL;
GRANT SELECT,INSERT,UPDATE ON asset.supply_due TO worker;
ANALYZE asset.supply_due;

-- Candles require a price and may contain provider history. Even before decimals arrive
-- the canonical swaps have a count. A corrected minute replaces its entire contribution.
CREATE TABLE market.swap_minutes (
  pool_id bigint,
  starts_at timestamptz,
  first_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  block_number bigint NOT NULL,
  swaps bigint NOT NULL CHECK (swaps>0),
  buys bigint NOT NULL CHECK (buys BETWEEN 0 AND swaps),
  missing_volume bigint NOT NULL CHECK (missing_volume BETWEEN 0 AND swaps),
  missing_fees bigint NOT NULL CHECK (missing_fees BETWEEN 0 AND swaps),
  volume_usd numeric CHECK (volume_usd>=0),
  fees_usd numeric CHECK (fees_usd>=0),
  first_quote numeric, first_base numeric, last_quote numeric, last_base numeric,
  PRIMARY KEY(pool_id,starts_at),
  CHECK (starts_at<=first_at AND first_at<=last_at AND last_at<starts_at+interval '1 minute'),
  CHECK ((volume_usd IS NULL)=(missing_volume>0)),
  CHECK ((fees_usd IS NULL)=(missing_fees>0))
);
-- One row per pool and minute that traded. A frame ends at the last trade where no chain head is followed, so its 48 h
-- are read for as long as that trade is stored: 30 days, a daily chunk and a daily run of the retention job. 35 days
-- keep every minute such a frame reads. At most one row per swap: at 2,000 swaps a second no more than 172.8 M rows
-- a day, and no more than 1,440 per pool a day.
-- The primary key serves both the minute repair and the frame read. A default index on starts_at alone would
-- let the planner read every pool's minutes to find one pool's.
SELECT create_hypertable('market.swap_minutes',by_range('starts_at',interval '1 day'),
  create_default_indexes => false);
ALTER TABLE market.swap_minutes SET (timescaledb.compress,timescaledb.compress_segmentby='pool_id',
  timescaledb.compress_orderby='starts_at DESC');
SELECT add_compression_policy('market.swap_minutes',interval '2 days');
SELECT add_retention_policy('market.swap_minutes',interval '35 days');
GRANT SELECT,INSERT,UPDATE,DELETE ON market.swap_minutes TO indexer;

-- From here on locks are held until the commit, so only the key check and the catch-up below read a whole table.
-- Writers of prices and tokens wait, their readers do not.
${lock(`LOCK TABLE market.pool_due,asset.usd_observations IN ACCESS EXCLUSIVE MODE;
      LOCK TABLE asset.prices,asset.tokens,market.pairs IN SHARE ROW EXCLUSIVE MODE;`)}
CREATE OR REPLACE TRIGGER market_dirty AFTER INSERT OR UPDATE OF price_usd,state,reason,routes,observed_at ON asset.prices
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
ALTER TABLE asset.supply_due ADD FOREIGN KEY (token_id) REFERENCES asset.tokens;
-- No price or token can change now. Catch up with those that did during the copy.
WITH wanted AS MATERIALIZED (
  SELECT token_id,chain_no FROM asset.prices JOIN asset.tokens USING(token_id)
  WHERE state='exact' AND address IS NOT NULL AND equivalent_id IS NULL
), gone AS (
  DELETE FROM asset.supply_due d WHERE NOT EXISTS (SELECT FROM wanted w WHERE w.token_id=d.token_id)
)
INSERT INTO asset.supply_due(token_id,chain_no) SELECT token_id,chain_no FROM wanted w
  WHERE NOT EXISTS (SELECT FROM asset.supply_due d WHERE d.token_id=w.token_id);

-- Pools predating this migration need a first fold. New pools are folded as their swaps arrive.
-- Minutes from rebuild_from_at on are still to be folded from the swaps; NULL owes none. revalue holds the times before
-- it whose price changed since they were folded.
ALTER TABLE market.pool_due ADD COLUMN rebuild_from_at timestamptz DEFAULT '-infinity',
  ADD COLUMN revalue tstzmultirange NOT NULL DEFAULT '{}';
ALTER TABLE market.pool_due ALTER COLUMN rebuild_from_at DROP DEFAULT;
GRANT UPDATE (rebuild_from_at,revalue) ON market.pool_due TO indexer;

-- The observation cursor already visits one bounded page. Invalidate that same page atomically
-- with its acknowledgement, including the part where an older price used to apply. A running rebuild keeps its
-- progress: it reads the new price itself from rebuild_from_at on, and only what it has passed is owed again.
CREATE FUNCTION market.quote_page() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path=pg_catalog,pg_temp AS $$
DECLARE until_at timestamptz;
BEGIN
  -- Any earlier price, not only the one just before, can have valued the trades from here on: the one before can be as
  -- new as this one, and hold for a shorter time.
  SELECT least(
    (SELECT observed_at FROM asset.usd_observations WHERE token_id=NEW.token_id
       AND observed_at>NEW.observed_at ORDER BY observed_at LIMIT 1),
    greatest(NEW.valid_until,NEW.previous_until,(SELECT max(greatest(valid_until,previous_until))
       FROM asset.usd_observations WHERE token_id=NEW.token_id AND observed_at<NEW.observed_at)))
  INTO until_at;
  UPDATE market.pool_due SET price_at=now(),window_at=now(),
    revalue=(revalue+tstzmultirange(tstzrange(NEW.observed_at,until_at,'[)')))
      *tstzmultirange(tstzrange(NULL,rebuild_from_at,'[)'))
  WHERE (token0_id=NEW.token_id OR token1_id=NEW.token_id)
    AND pool_id>OLD.after_pool AND (NEW.after_pool IS NULL OR pool_id<=NEW.after_pool);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION market.quote_page() FROM PUBLIC;
CREATE TRIGGER quote_page AFTER UPDATE OF after_pool ON asset.usd_observations
  FOR EACH ROW WHEN (OLD.after_pool IS NOT NULL AND NEW.after_pool IS DISTINCT FROM OLD.after_pool)
  EXECUTE FUNCTION market.quote_page();
ALTER TABLE asset.usd_observations ALTER COLUMN after_pool SET DEFAULT 0,
  ADD COLUMN previous_until timestamptz;
CREATE FUNCTION market.revise_quote() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  NEW.previous_until:=greatest(OLD.previous_until,OLD.valid_until);
  NEW.after_pool:=0;
  RETURN NEW;
END $$;
CREATE TRIGGER revise_quote BEFORE UPDATE OF price_usd,valid_until ON asset.usd_observations
  FOR EACH ROW WHEN ((NEW.price_usd,NEW.valid_until) IS DISTINCT FROM (OLD.price_usd,OLD.valid_until))
  EXECUTE FUNCTION market.revise_quote();

-- A changed denomination or pair orientation invalidates all surviving minutes for that pool.
CREATE FUNCTION market.revise_units() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='pairs' THEN
    UPDATE market.pool_due q SET rebuild_from_at='-infinity',revalue='{}',window_at=now()
    FROM market.pools p WHERE p.pool_id=q.pool_id AND p.pair_id=NEW.pair_id;
  ELSE
    UPDATE market.pool_due SET rebuild_from_at='-infinity',revalue='{}',window_at=now()
    WHERE token0_id=NEW.token_id OR token1_id=NEW.token_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION market.revise_units() FROM PUBLIC;
CREATE TRIGGER revise_units AFTER UPDATE OF decimals,equivalent_id ON asset.tokens FOR EACH ROW
  WHEN ((NEW.decimals,NEW.equivalent_id) IS DISTINCT FROM (OLD.decimals,OLD.equivalent_id))
  EXECUTE FUNCTION market.revise_units();
CREATE TRIGGER revise_units AFTER UPDATE OF quote_token_id ON market.pairs FOR EACH ROW
  WHEN (NEW.quote_token_id IS DISTINCT FROM OLD.quote_token_id) EXECUTE FUNCTION market.revise_units();

-- How long a sample speaks for the supply, as the worker that took it decided.
ALTER TABLE asset.supply_snapshots ADD COLUMN valid_until timestamptz;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
-- Dropping a trigger, column or table keeps readers out too, so take each such table at full strength at once.
${lock(`LOCK TABLE market.pool_due,asset.usd_observations,asset.prices,asset.tokens,market.pairs,
        asset.supply_snapshots,asset.supply_due,market.swap_minutes IN ACCESS EXCLUSIVE MODE;`)}
ALTER TABLE asset.supply_snapshots DROP COLUMN valid_until;
DROP TRIGGER revise_units ON asset.tokens;
DROP TRIGGER revise_units ON market.pairs;
DROP FUNCTION market.revise_units();
DROP TRIGGER revise_quote ON asset.usd_observations;
DROP FUNCTION market.revise_quote();
ALTER TABLE asset.usd_observations ALTER COLUMN after_pool DROP DEFAULT,DROP COLUMN previous_until;
DROP TRIGGER quote_page ON asset.usd_observations;
DROP FUNCTION market.quote_page();
ALTER TABLE market.pool_due DROP COLUMN rebuild_from_at,DROP COLUMN revalue;
DROP TABLE market.swap_minutes;
DROP TRIGGER market_dirty ON asset.prices;
CREATE TRIGGER market_dirty AFTER INSERT OR UPDATE ON asset.prices
  FOR EACH ROW EXECUTE FUNCTION market.invalidate_pool();
DROP TABLE asset.supply_due;
`,
  );
}

export default { up, down } satisfies Migration;
