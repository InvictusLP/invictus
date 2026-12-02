import { chainIdOf } from '@invictus/core';
import type { poolPathParamsSchema } from '@invictus/schemas';
import type pg from 'pg';
import type { z } from 'zod';
import { AppError } from '../http/problem.ts';
import { fromBase58 } from './address.ts';

export type PoolPath = z.infer<typeof poolPathParamsSchema>;

/** A pool the stored tables hold: its id, and when it was created on chain (Unix seconds) if that is known. */
export type StoredPool = { readonly poolId: string; readonly createdAt: number | null };

const FIND = `
SELECT p.pool_id::text AS pool_id, extract(epoch FROM p.created_on_chain_at)::bigint AS created_at
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
WHERE ch.caip2 = $1 AND pr.slug = $2 AND v.slug = $3 AND d.slug = $4 AND p.pool_ref = $5
  AND p.status IN ('discovered', 'verified')`;

/** The reference bytes a pool key names on its chain, or undefined when it is not a key of that chain. */
function referenceOf(chain: PoolPath['chain'], key: string): Buffer | undefined {
  if (chain === 'solana') return fromBase58(key);
  return /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(key) ? Buffer.from(key.slice(2), 'hex') : undefined;
}

/** The stored pool a link names; a link that names none, or is not a valid identity, is a 404, never a guess. */
export async function findPool(db: Pick<pg.Pool, 'query'>, path: PoolPath): Promise<StoredPool> {
  const reference = referenceOf(path.chain, path.poolKey);
  const { rows } = reference
    ? await db.query<{ pool_id: string; created_at: string | null }>(FIND, [
        chainIdOf(path.chain),
        path.protocol,
        path.variant,
        path.deployment,
        reference,
      ])
    : { rows: [] };
  const row = rows[0];
  if (!row) throw new AppError(404, 'not_found', 'No such pool');
  return { poolId: row.pool_id, createdAt: row.created_at === null ? null : Number(row.created_at) };
}

const QUOTE_VERSION = `
SELECT coalesce(ps.block_number::text, '0') AS state_block,
       coalesce(ps.revision::text, '0') AS state_rev,
       coalesce(pd.block_number::text, '0') AS depth_block,
       coalesce(pd.revision::text, '0') AS depth_rev,
       coalesce(bp.revision::text, '0') AS base_rev,
       coalesce(qp.revision::text, '0') AS quote_rev
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
JOIN market.pool_cards c ON c.pool_id = p.pool_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
WHERE ch.caip2 = $1 AND pr.slug = $2 AND v.slug = $3 AND d.slug = $4 AND p.pool_ref = $5
  AND p.status IN ('discovered', 'verified')`;

type QuoteVersionRow = {
  state_block: string;
  state_rev: string;
  depth_block: string;
  depth_rev: string;
  base_rev: string;
  quote_rev: string;
};

/**
 * The observed block and revisions a pool's quote depends on, so quotes share a cache entry only within the same
 * stored state, depth and token-price revision.
 */
export async function poolQuoteVersion(db: Pick<pg.Pool, 'query'>, path: PoolPath): Promise<string> {
  const reference = referenceOf(path.chain, path.poolKey);
  if (!reference) return '0.0.0.0.0.0';
  const { rows } = await db.query<QuoteVersionRow>(QUOTE_VERSION, [
    chainIdOf(path.chain),
    path.protocol,
    path.variant,
    path.deployment,
    reference,
  ]);
  const r = rows[0];
  if (!r) return '0.0.0.0.0.0';
  return `${r.state_block}.${r.state_rev}.${r.depth_block}.${r.depth_rev}.${r.base_rev}.${r.quote_rev}`;
}
