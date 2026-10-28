import type { Migration } from 'kysely/migration';
import foundation from './0001_foundation.ts';
import consoleSchema from './0002_console.ts';
import networkDex from './0003_network_dex.ts';
import asset from './0004_asset.ts';
import dexRelationshipKeys from './0004_dex_relationship_keys.ts';
import marketPools from './0005_market_pools.ts';
import marketPositions from './0006_market_positions.ts';
import marketSeries from './0007_market_series.ts';

/** Every migration, in order. A name is never changed once it has run anywhere. */
export const migrations: Record<string, Migration> = {
  '0001_foundation': foundation,
  '0002_console': consoleSchema,
  '0003_network_dex': networkDex,
  '0004_asset': asset,
  '0004_dex_relationship_keys': dexRelationshipKeys,
  '0005_market_pools': marketPools,
  '0006_market_positions': marketPositions,
  '0007_market_series': marketSeries,
};
