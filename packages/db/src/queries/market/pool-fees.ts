import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

/** A Solidly pool whose fee is read from its factory: the factory, the pool and the curve it asks for. */
export type PoolFeeTarget = Readonly<{ pool_id: string; factory: string; pool: string; stable: boolean }>;

// Read path: the pools of one chain and protocol after a cursor, in pool order, whose stored fee is missing or older
// than `staleBefore`; the left join reads one row per pool by its primary key. One query per page.
export const readPoolFeeTargets = async (
  db: Kysely<DB>,
  caip2: string,
  protocol: string,
  afterPoolId: string,
  staleBefore: Date,
  limit: number,
): Promise<PoolFeeTarget[]> => {
  const { rows } = await sql<PoolFeeTarget>`
    SELECT p.pool_id::text AS pool_id, encode(f.address, 'hex') AS factory, encode(p.pool_ref, 'hex') AS pool,
      coalesce(p.curve = 'stable', false) AS stable
    FROM market.pools p
    JOIN network.chains ch ON ch.chain_no = p.chain_no
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
    JOIN dex.contracts f ON f.deployment_id = p.deployment_id AND f.role = 'factory'
    LEFT JOIN market.pool_fees pf ON pf.pool_id = p.pool_id
    WHERE ch.caip2 = ${caip2} AND pr.slug = ${protocol} AND p.family = 'reserve' AND p.fee_ppb IS NULL
      AND p.pool_id > ${afterPoolId}::bigint AND (pf.observed_at IS NULL OR pf.observed_at < ${staleBefore})
    ORDER BY p.pool_id
    LIMIT ${limit}`.execute(db);
  return rows;
};

export type PoolFee = Readonly<{ poolId: string; feePpb: string }>;

// Write path: one statement for the page; a pool's row is replaced by a newer observation only, so a retry or a second
// process writes the same row.
export const writePoolFees = async (db: Kysely<DB>, fees: readonly PoolFee[], observedAt: Date): Promise<void> => {
  if (fees.length === 0) return;
  await sql`
    INSERT INTO market.pool_fees (pool_id, fee_ppb, observed_at)
    SELECT pool_id, fee_ppb, ${observedAt}
    FROM jsonb_to_recordset(${toRecords(fees.map((fee) => ({ pool_id: fee.poolId, fee_ppb: fee.feePpb })))}::jsonb)
      AS f(pool_id bigint, fee_ppb bigint)
    ON CONFLICT (pool_id) DO UPDATE SET fee_ppb = excluded.fee_ppb, observed_at = excluded.observed_at
    WHERE market.pool_fees.observed_at <= excluded.observed_at`.execute(db);
};
