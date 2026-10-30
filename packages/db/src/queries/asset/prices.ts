import { type Insertable, type Kysely, sql } from 'kysely';
import type { DB, Prices } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer writes route prices and the worker provider legs into one row per token, by the primary key
// (token_id). A trigger skips a write whose observed_at is older than the stored one, so the newer observation wins
// whichever process wrote last. The caller sends one price per token. A stored revision never moves back: a write that omits it keeps the stored one.
export const upsertPrices = async (db: Kysely<DB>, rows: readonly Insertable<Prices>[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO asset.prices (token_id, price_usd, state, reason, routes, total_supply, circulating_supply, review_id,
      supply_source, crosscheck, block_number, observed_at, revision)
    SELECT token_id, price_usd, state, reason, routes, total_supply, circulating_supply, review_id, supply_source,
      crosscheck, block_number, observed_at, coalesce(revision, 0)
    FROM jsonb_populate_recordset(NULL::asset.prices, ${toRecords(rows)}::jsonb)
    ON CONFLICT (token_id) DO UPDATE SET price_usd = excluded.price_usd, state = excluded.state,
      reason = excluded.reason, routes = excluded.routes, total_supply = excluded.total_supply,
      circulating_supply = excluded.circulating_supply, review_id = excluded.review_id,
      supply_source = excluded.supply_source, crosscheck = excluded.crosscheck,
      block_number = excluded.block_number, observed_at = excluded.observed_at,
      revision = greatest(asset.prices.revision, excluded.revision)`.execute(db);
};
