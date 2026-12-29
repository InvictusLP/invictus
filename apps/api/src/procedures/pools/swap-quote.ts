import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { findPool, poolQuoteVersion } from '../../reads/pool-path.ts';
import { NoQuote, type SwapQuoteRow, swapQuote } from '../../reads/swap-quote.ts';

const MAX_AGE_SECONDS = 5;

const READ = `
SELECT p.family, p.curve, ch.caip2, pr.slug AS protocol, v.slug AS variant,
       ps.fee_ppb::text AS fee_ppb, ps.sqrt_price::text AS sqrt_price, ps.tick, ps.liquidity::text AS liquidity,
       ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1, ps.extra, ps.block_number::text AS state_block,
       extract(epoch FROM ps.block_time)::bigint AS state_at, c.base_token_id = p.token0_id AS base_is_token0,
       pd.state AS depth_state, pd.reason AS depth_reason, pd.grid, pd.points,
       bt.address AS base_address, bt.symbol AS base_symbol, bt.name AS base_name, bt.logo_url AS base_logo,
       bt.decimals AS base_decimals, bt.trust_tier AS base_trust, bt.fee_category AS base_category,
       bp.price_usd::text AS base_price, bp.state AS base_price_state, bp.reason AS base_price_reason,
       extract(epoch FROM bp.observed_at)::bigint AS base_price_at,
       qt.address AS quote_address, qt.symbol AS quote_symbol, qt.name AS quote_name, qt.logo_url AS quote_logo,
       qt.decimals AS quote_decimals, qt.trust_tier AS quote_trust,
       qp.price_usd::text AS quote_price, qp.state AS quote_price_state, qp.reason AS quote_price_reason,
       extract(epoch FROM qp.observed_at)::bigint AS quote_price_at
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
JOIN market.pool_cards c ON c.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = c.base_token_id
JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
WHERE p.pool_id = $1`;

/**
 * What a swap of the pool's own tokens would do now, from the pool's stored tick state and its own math in process;
 * the answer is built once per pool, query and five-second bucket, so identical quotes in one block cost one
 * computation. A swap this cannot vouch for answers 400 (the request) or 503 (the stored data), never a guess.
 */
export const quoteSwap = handler(
  'quoteSwap',
  async ({ services, settings, clock }, { path, query }) => {
    const pool = await findPool(services.pool, path);
    const { rows } = await services.pool.query<SwapQuoteRow>(READ, [pool.poolId]);
    const row = rows[0];
    if (!row) throw new AppError(404, 'not_found', 'No such pool');
    const { staleAfterSeconds, depthPlaces } = settings()['api.market'];
    try {
      return swapQuote(row, query, ['pool'], {
        fresh: { now: Math.floor(clock.now() / 1000), staleAfter: staleAfterSeconds },
        places: depthPlaces,
        autoSlippagePercent: settings()['api.quote'].autoSlippagePercent,
        ttlSeconds: MAX_AGE_SECONDS,
      });
    } catch (error) {
      if (error instanceof NoQuote)
        throw error.kind === 'request'
          ? new AppError(400, 'invalid_input', error.message)
          : new AppError(503, 'unavailable', error.message);
      throw error;
    }
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 0,
    version: async ({ services, clock }, { path }) => {
      const rev = await poolQuoteVersion(services.pool, path);
      return `${rev}.${Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))}`;
    },
  },
);
