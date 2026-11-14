import { type Ctx, handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { type DepthRow, depthAnswer, NoDepth } from '../../reads/depth.ts';
import { findPool } from '../../reads/pool-path.ts';

const MAX_AGE_SECONDS = 5;

const READ = `
SELECT p.family, p.curve, pr_.slug AS protocol, v.slug AS variant, p.bin_step, ps.active_bin_id, t0.decimals AS decimals0, t1.decimals AS decimals1, pc.base_token_id = p.token0_id AS base_is_token0,
       ps.sqrt_price::text AS sqrt_price, ps.tick, ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1, extract(epoch FROM ps.block_time)::bigint AS state_at,
       pd.state AS depth_state, pd.reason AS depth_reason, pd.grid, pd.points,
       pr.price_usd::text AS quote_price, pr.state AS quote_price_state, pr.reason AS quote_price_reason,
       extract(epoch FROM pr.observed_at)::bigint AS quote_price_at
FROM market.pools p
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr_ ON pr_.protocol_id = v.protocol_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
LEFT JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices pr ON pr.token_id = pc.quote_token_id
WHERE p.pool_id = $1`;

/** The pool's liquidity in price bins around its price, from the indexer's state and distribution. */
export const getPoolDepth = handler(
  'getPoolDepth',
  async ({ services, settings, clock }: Ctx, { path }) => {
    const pool = await findPool(services.pool, path);
    const { rows } = await services.pool.query<DepthRow>(READ, [pool.poolId]);
    const row = rows[0];
    if (!row) throw new AppError(404, 'not_found', 'No such pool');
    const { staleAfterSeconds, depthBinTicks, depthBinsEachSide, depthPlaces } = settings()['api.market'];
    try {
      return depthAnswer(row, Math.floor(clock.now() / 1000), {
        binTicks: depthBinTicks,
        binsEachSide: depthBinsEachSide,
        places: depthPlaces,
        staleAfterSeconds,
      });
    } catch (error) {
      if (error instanceof NoDepth) throw new AppError(503, 'unavailable', error.message);
      throw error;
    }
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 30,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
