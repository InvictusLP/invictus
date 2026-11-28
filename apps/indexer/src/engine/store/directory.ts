import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { PoolDirectory } from './flush.ts';

type Row = {
  pool_id: string;
  pool_ref: string;
  contract: boolean;
  manager: string | null;
  d0: number | null;
  d1: number | null;
  bin_step: number | null;
  family: string;
  curve: string | null;
};

/**
 * The pools of a chain the store can write swaps for, by the key the handlers use: a contract pool is its address, a
 * pool inside a singleton manager is `<manager>:<pool id>`. A pool whose tokens have no known decimals is in it with
 * null decimals: its swaps are stored, its candles cannot be priced yet, and a missing figure is absent, not zero. One
 * query however many pools.
 */
export async function loadDirectory(db: Kysely<DB>, chainNo: number): Promise<PoolDirectory> {
  const { rows } = await sql<Row>`
    SELECT p.pool_id::text AS pool_id, encode(p.pool_ref, 'hex') AS pool_ref, p.pool_model = 'contract' AS contract,
      encode(m.address, 'hex') AS manager, t0.decimals AS d0, t1.decimals AS d1,
      p.bin_step, p.family, p.curve
    FROM market.pools p
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    LEFT JOIN dex.contracts m ON m.deployment_id = p.deployment_id AND m.role = 'pool_manager'
    WHERE p.chain_no = ${chainNo} AND p.status IN ('discovered', 'verified')`.execute(db);
  return new Map(
    rows.flatMap((row) => {
      if (!row.contract && row.manager === null) return [];
      const key = row.contract ? `0x${row.pool_ref}` : `0x${row.manager}:0x${row.pool_ref}`;
      return [
        [
          key,
          {
            poolId: row.pool_id,
            decimals0: row.d0,
            decimals1: row.d1,
            binStep: row.bin_step,
            // An oracle pool and a stable-curve pool leave no price behind: each swap's amounts are the price.
            byAmounts: row.family === 'oracle' || row.curve === 'stable',
          },
        ] as const,
      ];
    }),
  );
}
