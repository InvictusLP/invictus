import { SIBLING_LIMIT } from '@invictus/schemas';
import { handler } from '../../http/bind.ts';
import { budgetPrincipal } from '../../http/principal.ts';
import { AppError } from '../../http/problem.ts';
import { CARD_COLUMNS, CARD_JOINS, WINDOW_COLUMNS } from '../../reads/discover.ts';
import type { CardRow } from '../../reads/pool-card.ts';
import { type DetailRow, poolDetail } from '../../reads/pool-detail.ts';
import { findPool } from '../../reads/pool-path.ts';

const MAX_AGE_SECONDS = 5;

const WINDOW_JOIN = `LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'`;

const READ = `
SELECT ${CARD_COLUMNS}, ${WINDOW_COLUMNS},
       c.liquidity, c.base_token_id = p.token0_id AS base_is_token0, p.curve,
       ps.sqrt_price::text AS sqrt_price, ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1,
       extract(epoch FROM ps.block_time)::bigint AS state_at,
       pa.reason AS orientation_reason, pa.confidence AS orientation_confidence,
       bt.trust_tier AS base_trust, qt.trust_tier AS quote_trust,
       qp.price_usd::text AS quote_price, qp.state AS quote_price_state, qp.reason AS quote_price_reason,
       extract(epoch FROM qp.observed_at)::bigint AS quote_price_at,
       n.total_supply::text AS base_total_supply,
       CASE WHEN n.review_id=bp.review_id AND n.total_supply=bp.total_supply
         THEN n.circulating::text END AS base_circulating_supply,
       extract(epoch FROM n.observed_at)::bigint AS supply_at,
       floor(extract(epoch FROM n.valid_until))::bigint AS supply_until,
       lk.source AS locked_source, lk.locked_liquidity_pct::text AS locked_pct,
       extract(epoch FROM coalesce(lk.observed_at,
         CASE WHEN NOT (lk.findings @> '{"transient": true}') THEN lk.checked_at END))::bigint AS locked_at,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('source', r.source, 'buy_tax_bps', r.buy_tax_bps,
                 'sell_tax_bps', r.sell_tax_bps, 'findings', r.findings, 'at', extract(epoch FROM r.checked_at)::bigint) ORDER BY r.source)
         FROM asset.risks r WHERE r.token_id = c.base_token_id), '[]'::jsonb) AS risks
FROM market.pool_cards c ${CARD_JOINS} ${WINDOW_JOIN}
JOIN market.pairs pa ON pa.pair_id = p.pair_id
LEFT JOIN market.pool_state ps ON ps.pool_id = c.pool_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN LATERAL (SELECT observed_at, valid_until, total_supply, circulating, review_id FROM asset.supply_snapshots
  WHERE token_id = c.base_token_id ORDER BY observed_at DESC LIMIT 1) n ON true
LEFT JOIN market.pool_risks lk ON lk.pool_id = c.pool_id
WHERE c.pool_id = $1`;

const SIBLINGS = `
SELECT ${CARD_COLUMNS}, ${WINDOW_COLUMNS}
FROM market.pool_cards c ${CARD_JOINS} ${WINDOW_JOIN}
WHERE (c.base_token_id, c.chain_no) = (SELECT base_token_id, chain_no FROM market.pool_cards WHERE pool_id = $1)
  AND c.pool_id <> $1
ORDER BY c.tvl_usd DESC NULLS LAST, c.pool_id
LIMIT $2`;

const FLAGS = `
SELECT action, enabled FROM execution.action_flags
WHERE deployment_id = (SELECT deployment_id FROM market.pools WHERE pool_id = $1)`;

const COVERED = 'SELECT DISTINCT resolution FROM market.candle_coverage WHERE pool_id = $1';

/**
 * One pool from the stored cards, windows, state and checks. Viewing it asks for its figures again when they are past
 * the stale bound, once per pool within the suppression window and within the caller's budget (a Redis mark; no outbox
 * row). A failure to ask is logged, not shown.
 */
export const getPool = handler(
  'getPool',
  async (ctx, { path }) => {
    const { services, settings, clock, log, attention } = ctx;
    const pool = await findPool(services.pool, path);
    const db = services.pool;
    const [read, siblings, flags, covered] = await Promise.all([
      db.query<DetailRow>(READ, [pool.poolId]),
      db.query<CardRow>(SIBLINGS, [pool.poolId, SIBLING_LIMIT]),
      db.query<{ action: string; enabled: boolean }>(FLAGS, [pool.poolId]),
      db.query<{ resolution: string }>(COVERED, [pool.poolId]),
    ]);
    const row = read.rows[0];
    const { staleAfterSeconds, securityStaleAfterSeconds, depthPlaces } = settings()['api.market'];
    const detail =
      row &&
      poolDetail(
        {
          row,
          siblings: siblings.rows,
          flags: new Map(flags.rows.map(({ action, enabled }) => [action, enabled])),
          covered: new Set(covered.rows.map(({ resolution }) => resolution)),
        },
        {
          fresh: { now: Math.floor(clock.now() / 1000), staleAfter: staleAfterSeconds },
          securityStaleAfter: securityStaleAfterSeconds,
          places: depthPlaces,
        },
      );
    if (!row || !detail) throw new AppError(404, 'not_found', 'No such pool');
    await attention
      .markStale(budgetPrincipal(ctx), [{ chain: row.caip2, pool: pool.poolId, asOfMs: Number(row.as_of) * 1000 }])
      .catch((error: unknown) => log.error({ err: error }, 'asking for a stale pool failed'));
    return detail;
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 30,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
