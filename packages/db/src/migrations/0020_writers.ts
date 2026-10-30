import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// One writing process per table. The earlier grants let the indexer write all of network and market and the worker all
// of asset and market; here both lose that and get back only the tables they own. Reads stay as granted.
// tests/integration/writers.test.ts holds the table of writers and checks it against these grants. A table two
// processes write says so in that table, with the reason.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, dex, asset, market FROM indexer, worker;

-- Indexer: chain data. DELETE is the reorg rollback.
GRANT INSERT, UPDATE, DELETE ON network.blocks, network.checkpoints, network.reorgs,
  network.event_conflicts, network.rpc_usage, network.quarantine, market.pools, market.incentives,
  market.pool_state, market.pool_windows, market.positions, market.position_ranges, market.position_bins,
  market.limit_orders, market.limit_order_levels, market.swaps, market.position_events, market.candles_ltf,
  market.candles_htf, market.candle_coverage TO indexer;
-- Where two processes write one row, each gets its own columns. heads: the indexer the heights, the worker the gas
-- figures. hooks: the indexer inserts what it discovers; the review columns stay the console's.
GRANT INSERT (chain_no, latest_block, safe_block, finalized_block, latest_time, updated_at) ON network.heads TO indexer;
GRANT UPDATE (latest_block, safe_block, finalized_block, latest_time, updated_at) ON network.heads TO indexer;
GRANT INSERT (deployment_id, address, permissions, returns_delta) ON dex.hooks TO indexer;
-- A token seen first in an event: the row's identity only, the worker fills the rest. A route price is the indexer's,
-- a provider leg the worker's.
GRANT INSERT (chain_no, vm, standard, address) ON asset.tokens TO indexer;
GRANT INSERT, UPDATE ON asset.prices TO indexer;

-- Worker: what providers and valuation produce.
GRANT INSERT, UPDATE ON network.rpc_health, network.day_blocks, network.rpc_usage, asset.tokens,
  asset.metadata, asset.tags, asset.risks, asset.list_entries, asset.prices, asset.fiat_rates, asset.supply_snapshots,
  market.pairs, market.orientation_changes, market.pool_depth, market.pool_risks, market.pool_cards,
  market.directory_counts, market.pool_days, market.position_days, market.position_values, market.candles_htf,
  market.candle_coverage TO worker;
GRANT INSERT (chain_no, gas_price, swap_gas_usd, updated_at) ON network.heads TO worker;
GRANT UPDATE (gas_price, swap_gas_usd, updated_at) ON network.heads TO worker;

-- Two writers share a token's price row, so the newer observation always wins: an older write is skipped.
CREATE FUNCTION asset.keep_newer_price() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.observed_at < OLD.observed_at THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_newer BEFORE UPDATE ON asset.prices
  FOR EACH ROW EXECUTE FUNCTION asset.keep_newer_price();

-- A lease row belongs to the process that takes its kind: the indexer the chains' tails, the worker its loops.
ALTER TABLE system.indexer_lease ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY indexer_kind ON system.indexer_lease TO indexer USING (kind = 'indexer') WITH CHECK (kind = 'indexer');
CREATE POLICY worker_kinds ON system.indexer_lease TO worker USING (kind <> 'indexer') WITH CHECK (kind <> 'indexer');
`,
  );
}

// Back to the grants before this migration.
async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TRIGGER keep_newer ON asset.prices;
DROP FUNCTION asset.keep_newer_price();
DROP POLICY worker_kinds ON system.indexer_lease;
DROP POLICY indexer_kind ON system.indexer_lease;
ALTER TABLE system.indexer_lease NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, dex, asset, market FROM indexer, worker;
REVOKE INSERT (chain_no, latest_block, safe_block, finalized_block, latest_time, updated_at),
  UPDATE (latest_block, safe_block, finalized_block, latest_time, updated_at) ON network.heads FROM indexer;
REVOKE INSERT (deployment_id, address, permissions, returns_delta) ON dex.hooks FROM indexer;
REVOKE INSERT (chain_no, gas_price, swap_gas_usd, updated_at), UPDATE (gas_price, swap_gas_usd, updated_at)
  ON network.heads FROM worker;
REVOKE INSERT (chain_no, vm, standard, address) ON asset.tokens FROM indexer;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, market TO indexer;
REVOKE DELETE ON network.quarantine FROM indexer;  -- 0019 never granted it
GRANT INSERT, UPDATE ON asset.tokens, asset.metadata, dex.hooks TO indexer;
GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA asset, market TO worker;
REVOKE INSERT, UPDATE ON asset.supply_exclusions, asset.supply_reviews, asset.anchors, asset.groups,
  asset.launchpads FROM worker;
GRANT INSERT, UPDATE ON network.day_blocks, network.rpc_health, network.heads, network.rpc_usage TO worker;
`,
  );
}

export default { up, down } satisfies Migration;
