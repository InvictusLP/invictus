import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// One writing process per table (ADR-0209, etl.md §1.2). 0016 let the indexer write all of network and market and the
// worker all of asset and market; here both lose that and get back only the tables they own. Reads stay as granted.
// test/writers.test.ts holds the table of writers and checks it against these grants. A table two processes write
// says so in that table, with the reason.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, dex, asset, market FROM indexer, worker;

-- Indexer: chain data. DELETE is the reorg rollback.
GRANT INSERT, UPDATE, DELETE ON network.blocks, network.heads, network.checkpoints, network.reorgs,
  network.event_conflicts, network.rpc_usage, network.quarantine, dex.hooks, market.pools, market.incentives,
  market.pool_state, market.pool_windows, market.positions, market.position_ranges, market.position_bins,
  market.limit_orders, market.limit_order_levels, market.swaps, market.position_events, market.candles_ltf,
  market.candles_htf, market.candle_coverage TO indexer;
-- A token seen first in an event: the row's identity only, the worker fills the rest. A route price is the indexer's,
-- a provider leg the worker's.
GRANT INSERT (chain_no, vm, standard, address) ON asset.tokens TO indexer;
GRANT INSERT, UPDATE ON asset.prices TO indexer;

-- Worker: what providers and valuation produce.
GRANT INSERT, UPDATE ON network.heads, network.rpc_health, network.day_blocks, network.rpc_usage, asset.tokens,
  asset.metadata, asset.tags, asset.risks, asset.list_entries, asset.prices, asset.fiat_rates, asset.supply_snapshots,
  market.pairs, market.orientation_changes, market.pool_depth, market.pool_risks, market.pool_cards,
  market.directory_counts, market.pool_days, market.position_days, market.position_values, market.candles_htf,
  market.candle_coverage TO worker;
`,
  );
}

// Back to 0016's grants.
async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, dex, asset, market FROM indexer, worker;
REVOKE INSERT (chain_no, vm, standard, address) ON asset.tokens FROM indexer;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, market TO indexer;
GRANT INSERT, UPDATE ON asset.tokens, asset.metadata, dex.hooks TO indexer;
GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA asset, market TO worker;
REVOKE INSERT, UPDATE ON asset.supply_exclusions, asset.supply_reviews, asset.anchors, asset.groups,
  asset.launchpads FROM worker;
GRANT INSERT, UPDATE ON network.day_blocks, network.rpc_health, network.heads, network.rpc_usage TO worker;
`,
  );
}

export default { up, down } satisfies Migration;
