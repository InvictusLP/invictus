import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A pool's stored live fields, as text; a figure the state does not hold is NULL. */
export type WarmPool = Readonly<{
  pool_id: string;
  sqrt_price: string | null;
  tick: number | null;
  active_bin_id: number | null;
  liquidity: string | null;
  fee_ppb: string | null;
  revision: string;
}>;

// Read path: the worker's warm-up walks the pools' state by the primary key of market.pool_state, `limit` at a time,
// to write the live keys of a cache that lost them.
export const readWarmPools = async (db: Kysely<DB>, after: string | undefined, limit: number): Promise<WarmPool[]> => {
  const { rows } = await sql<WarmPool>`
    SELECT pool_id::text AS pool_id, sqrt_price::text AS sqrt_price, tick, active_bin_id, liquidity::text AS liquidity,
      fee_ppb::text AS fee_ppb, revision::text AS revision
    FROM market.pool_state
    WHERE pool_id > ${after ?? '0'}::bigint
    ORDER BY pool_id
    LIMIT ${limit}`.execute(db);
  return rows;
};
