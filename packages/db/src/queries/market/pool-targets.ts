import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** What a refresh needs to read one pool: where it lives, which variant decodes it, and its token addresses in hex. */
export type PoolTarget = Readonly<{
  pool_id: string;
  deployment_id: number;
  caip2: string;
  protocol: string;
  variant: string;
  pool_ref: string;
  /** NULL for the native coin. */
  token0: string | null;
  token1: string | null;
}>;

// Read path: the worker's refresh pass resolves the pools of one batch of due members in one query, by the primary key
// of market.pools.
export const readPoolTargets = async (db: Kysely<DB>, poolIds: readonly string[]): Promise<PoolTarget[]> => {
  if (poolIds.length === 0) return [];
  const { rows } = await sql<PoolTarget>`
    SELECT p.pool_id::text AS pool_id, p.deployment_id, c.caip2, pr.slug AS protocol, v.slug AS variant,
      encode(p.pool_ref, 'hex') AS pool_ref, encode(t0.address, 'hex') AS token0, encode(t1.address, 'hex') AS token1
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    JOIN dex.variants v USING (variant_id)
    JOIN dex.protocols pr USING (protocol_id)
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE p.pool_id = ANY(${poolIds}::bigint[])`.execute(db);
  return rows;
};
