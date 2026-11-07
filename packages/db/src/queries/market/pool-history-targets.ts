import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A pool by the parts of its identity, as the database holds them. */
export type UncoveredPool = Readonly<{
  pool_id: string;
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  pool_model: 'contract' | 'singleton' | 'account';
  /** The pool's reference in hex without `0x`. */
  pool_ref: string;
}>;

// Read path: the worker's attention pass finds, among a page of attended pools, the ones whose history nothing has filled (no
// coverage row of the history or provider source; the indexer's own rows cover only what it saw), by the primary key of
// market.candle_coverage.
export const readUncoveredPools = async (db: Kysely<DB>, poolIds: readonly string[]): Promise<UncoveredPool[]> => {
  if (poolIds.length === 0) return [];
  const { rows } = await sql<UncoveredPool>`
    SELECT p.pool_id::text AS pool_id, c.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
      v.pool_model, encode(p.pool_ref, 'hex') AS pool_ref
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    JOIN dex.variants v USING (variant_id)
    JOIN dex.protocols pr USING (protocol_id)
    JOIN dex.deployments d USING (deployment_id)
    WHERE p.pool_id = ANY(${poolIds}::bigint[])
      AND NOT EXISTS (
        SELECT 1 FROM market.candle_coverage k WHERE k.pool_id = p.pool_id AND k.source IN ('history', 'provider'))`.execute(
    db,
  );
  return rows;
};
