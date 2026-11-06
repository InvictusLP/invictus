import type { SearchHit } from '@invictus/contracts';
import { type Ctx, handler } from '../../http/bind.ts';
import type { ShownPool } from '../../live/attention.ts';
import { figure } from '../../reads/figure.ts';
import { type CardRow, poolSummary } from '../../reads/pool-card.ts';
import { searchQuery } from '../../reads/search.ts';

type HitRow = CardRow & { hour_volume_usd: string | null; hour_as_of: string | null; matched: SearchHit['matched'] };

/** Who spends the marking budget: a signed-in caller by principal, anyone else by address. */
const principalOf = ({ caller }: Ctx): string =>
  caller.kind === 'session' ? `user:${caller.principal}` : caller.kind === 'anon' ? `ip:${caller.ip}` : 'service';

/**
 * Pools by symbols or address from the stored cards. A hit shows the hour's volume and the day's APR. The pools shown
 * whose figures are past the stale bound are asked for once, after the rows are read: the answer waits for that (a few
 * Redis commands per stale pool, bounded by the limit), and a failure to ask is logged, not shown. Not cached: the
 * marking spends the caller's own budget.
 */
export const searchPools = handler('searchPools', async (ctx, { query }) => {
  const { services, settings, clock, log, attention } = ctx;
  const sql = searchQuery(query.q, query.limit);
  const { rows } = await services.pool.query<HitRow>(sql.text, sql.values);
  const now = Math.floor(clock.now() / 1000);
  const fresh = { now, staleAfter: settings()['api.market'].staleAfterSeconds };
  const shown: ShownPool[] = [];
  const pools = rows.flatMap((row) => {
    const summary = poolSummary(row, fresh);
    if (!summary) {
      log.warn({ pool: row.pool_id }, 'pool left out: a token has no symbol, name or decimals');
      return [];
    }
    const hit: SearchHit = {
      identity: summary.identity,
      base: summary.base,
      quote: summary.quote,
      feePercent: summary.feePercent,
      spacing: summary.spacing,
      launchpad: summary.launchpad,
      hook: summary.hook,
      tags: summary.tags,
      priceUsd: summary.priceUsd,
      createdAt: summary.createdAt,
      tokenCreatedAt: summary.tokenCreatedAt,
      marketCapUsd: summary.marketCapUsd,
      tvlUsd: summary.tvlUsd,
      volumeUsd: figure(row.hour_volume_usd, row.hour_as_of, 'no figure for the last hour', fresh),
      feeAprPercent: summary.feeAprPercent,
      sources: summary.sources,
      matched: row.matched,
    };
    shown.push({ chain: row.caip2, pool: row.pool_id, asOfMs: Number(row.as_of) * 1000 });
    return [hit];
  });
  await attention
    .markStale(principalOf(ctx), shown)
    .catch((error: unknown) => log.error({ err: error }, 'asking for stale search results failed'));
  return { pools, asOf: rows.length > 0 ? Math.min(...rows.map((row) => Number(row.as_of))) : now };
});
