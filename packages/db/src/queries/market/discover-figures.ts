import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** The figures a Discover sort orders by, as text; a figure the stored card or window lacks is NULL. */
export type DiscoverFigures = Readonly<{
  pool_id: string;
  tvl: string | null;
  price: string | null;
  fdv: string | null;
  /** Market cap only once the token's supply exclusions were reviewed, as the list's own query does. */
  marketCap: string | null;
  /** Pool creation as Unix seconds. */
  age: string | null;
  volume: string | null;
  fees: string | null;
  apr: string | null;
}>;

// Read path: the worker's discover pass reads the figures of a page of pools by the primary key of market.pool_cards
// and the key (pool_id, timeframe) of market.pool_windows, for the one timeframe a warm list is kept over.
export const readDiscoverFigures = async (
  db: Kysely<DB>,
  poolIds: readonly string[],
  timeframe: string,
): Promise<DiscoverFigures[]> => {
  if (poolIds.length === 0) return [];
  const { rows } = await sql<DiscoverFigures>`
    SELECT c.pool_id::text AS pool_id, c.tvl_usd::text AS tvl, c.price_usd::text AS price, c.fdv_usd::text AS fdv,
      CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd::text END AS "marketCap",
      extract(epoch FROM c.pool_created_at)::bigint::text AS age,
      w.volume_usd::text AS volume, w.fees_usd::text AS fees, w.fee_apr::text AS apr
    FROM market.pool_cards c
    LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = ${timeframe}
    WHERE c.pool_id = ANY(${poolIds}::bigint[])`.execute(db);
  return rows;
};
