import type { DB } from '@invictus/db';
import { UnrecoverableError } from 'bullmq';
import { type Kysely, sql } from 'kysely';
import type { Payload } from '../queues.ts';

export type PoolIdentity = Payload<'candle-repair'>['pool'];

export type StoredPool = Readonly<{
  poolId: string;
  chainNo: number;
  decimals0: number | null;
  decimals1: number | null;
  /** The hex of the pool's token0 and token1 addresses, no prefix, in the pool's own order. */
  token0: string;
  token1: string;
  /** When the pool was created on chain, in Unix seconds, if known. */
  createdAt: number | null;
}>;

/**
 * The stored pool an identity names, or undefined when there is none. Only a pool addressed by hex bytes is found:
 * another kind of key is refused without a retry.
 */
export async function findPool(db: Kysely<DB>, pool: PoolIdentity): Promise<StoredPool | undefined> {
  if (!/^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(pool.poolKey.value))
    throw new UnrecoverableError('only a pool addressed by hex bytes can be read here');
  const { rows } = await sql<{
    pool_id: string;
    chain_no: number;
    decimals0: number | null;
    decimals1: number | null;
    token0: string;
    token1: string;
    created_at: string | null;
  }>`
    SELECT p.pool_id::text AS pool_id, p.chain_no, t0.decimals AS decimals0, t1.decimals AS decimals1,
           encode(t0.address, 'hex') AS token0, encode(t1.address, 'hex') AS token1,
           extract(epoch FROM p.created_on_chain_at)::bigint::text AS created_at
    FROM market.pools p
    JOIN network.chains ch ON ch.chain_no = p.chain_no
    JOIN dex.deployments d ON d.deployment_id = p.deployment_id
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE ch.caip2 = ${pool.chain} AND pr.slug = ${pool.protocol} AND v.slug = ${pool.variant}
      AND d.slug = ${pool.deployment} AND p.pool_ref = ${Buffer.from(pool.poolKey.value.slice(2), 'hex')}`.execute(db);
  const row = rows[0];
  return (
    row && {
      poolId: row.pool_id,
      chainNo: row.chain_no,
      decimals0: row.decimals0,
      decimals1: row.decimals1,
      token0: row.token0,
      token1: row.token1,
      createdAt: row.created_at === null ? null : Number(row.created_at),
    }
  );
}
