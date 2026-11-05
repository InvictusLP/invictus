import { poolPathParamsSchema } from '@invictus/contracts';
import type pg from 'pg';
import { AppError } from '../http/problem.ts';
import { findPool } from '../reads/pool-path.ts';
import type { Profile } from './wire.ts';

/** Which token of the pool is its base, and the decimals of both: what a stored swap or candle needs to be shown. */
const PROFILE = `
SELECT pc.base_token_id = p.token0_id AS base_is_token0, t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
WHERE p.pool_id = $1`;

/**
 * The pool a topic `pool/<chain>/<protocol>/<variant>/<deployment>/<key>` names, with what shows its figures; undefined
 * when none is stored. A pool without a card or a token's decimals cannot be shown yet: that is `unavailable`, not
 * a guess.
 */
export async function poolOfTopic(
  db: Pick<pg.Pool, 'query'>,
  topic: string,
  places: number,
): Promise<Profile | undefined> {
  const [, chain, protocol, variant, deployment, poolKey] = topic.split('/');
  const path = poolPathParamsSchema.safeParse({ chain, protocol, variant, deployment, poolKey });
  if (!path.success) return undefined;
  let poolId: string;
  try {
    poolId = (await findPool(db, path.data)).poolId;
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return undefined;
    throw error;
  }
  const { rows } = await db.query<{ base_is_token0: boolean; decimals0: number | null; decimals1: number | null }>(
    PROFILE,
    [poolId],
  );
  const row = rows[0];
  if (typeof row?.decimals0 !== 'number' || typeof row.decimals1 !== 'number') throw new Error('unavailable');
  return { poolId, baseIsToken0: row.base_is_token0, decimals0: row.decimals0, decimals1: row.decimals1, places };
}
