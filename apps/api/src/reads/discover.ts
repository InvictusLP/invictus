import { chainIdOf } from '@invictus/core';
import type { PoolListQuery } from '@invictus/schemas';
import type { Cursor } from './keyset.ts';

/** A market cap shown only once the token's supply exclusions were reviewed, as the row itself does. */
const REVIEWED_MARKET_CAP = "CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd END";

/** A sortable figure: its SQL expression and the type a cursor's value is read back as. */
export const SORTS = {
  tvl: ['c.tvl_usd', 'numeric'],
  marketCap: [REVIEWED_MARKET_CAP, 'numeric'],
  fdv: ['c.fdv_usd', 'numeric'],
  price: ['c.price_usd', 'numeric'],
  age: ['c.pool_created_at', 'timestamptz'],
  volume: ['w.volume_usd', 'numeric'],
  fees: ['w.fees_usd', 'numeric'],
  apr: ['w.fee_apr', 'numeric'],
} as const satisfies Record<PoolListQuery['sort'], readonly [string, string]>;

/** Range filters: the query's `min`/`max` name, and the figure each bounds. */
const RANGES = [
  ['MarketCapUsd', REVIEWED_MARKET_CAP],
  ['TvlUsd', 'c.tvl_usd'],
  ['VolumeUsd', 'w.volume_usd'],
  ['FeesUsd', 'w.fees_usd'],
  ['AprPercent', 'w.fee_apr'],
  ['FeePercent', 'c.fee_ppb::numeric / 10000000'],
  ['PriceChangePercent', 'w.price_change_pct'],
  ['PoolAgeMinutes', 'extract(epoch FROM now() - c.pool_created_at) / 60'],
  ['TokenAgeHours', 'extract(epoch FROM now() - c.token_created_at) / 3600'],
  ['Spacing', 'c.spacing'],
] as const;

/** The columns of one pool row. */
export const CARD_COLUMNS = `
  c.pool_id::text AS pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
  p.pool_model, p.pool_ref, c.fee_ppb::text AS fee_ppb, c.spacing, v.family, c.has_hook, h.address AS hook,
  l.slug AS launchpad_slug, l.name AS launchpad_name, c.tags,
  extract(epoch FROM c.pool_created_at)::bigint AS pool_created_at,
  extract(epoch FROM c.token_created_at)::bigint AS token_created_at,
  c.price_usd::text AS price_usd, c.market_cap_usd::text AS market_cap_usd, c.fdv_usd::text AS fdv_usd,
  c.circulating_pct::text AS circulating_pct, c.tvl_usd::text AS tvl_usd,
  c.gaps, c.sources, extract(epoch FROM c.as_of)::bigint AS as_of,
  bt.address AS base_address, bt.symbol AS base_symbol, bt.name AS base_name, bt.logo_url AS base_logo,
  bt.decimals AS base_decimals, qt.address AS quote_address, qt.symbol AS quote_symbol, qt.name AS quote_name,
  qt.logo_url AS quote_logo, qt.decimals AS quote_decimals`;

export const CARD_JOINS = `
  JOIN market.pools p ON p.pool_id = c.pool_id
  JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
  JOIN dex.deployments d ON d.deployment_id = p.deployment_id
  JOIN dex.variants v ON v.variant_id = c.variant_id
  JOIN dex.protocols pr ON pr.protocol_id = c.protocol_id
  JOIN asset.tokens bt ON bt.token_id = c.base_token_id
  JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
  LEFT JOIN dex.hooks h ON h.hook_id = p.hook_id
  LEFT JOIN asset.launchpads l ON l.launchpad_id = c.launchpad_id`;

export const WINDOW_TIMES = `
  floor(extract(epoch FROM w.as_of))::bigint AS window_as_of,
  extract(epoch FROM (w.sources->>'starts_at')::timestamptz)::bigint AS window_start`;

export const WINDOW_COLUMNS = `
  w.price_change_pct::text AS price_change_pct, w.volume_usd::text AS volume_usd,
  w.volume_prev_usd::text AS volume_prev_usd, w.fees_usd::text AS fees_usd, w.fees_prev_usd::text AS fees_prev_usd,
  w.tvl_usd::text AS window_tvl_usd, w.tvl_prev_usd::text AS tvl_prev_usd, w.fee_apr::text AS fee_apr,
  w.fee_apr_prev::text AS fee_apr_prev, w.trend::text[] AS trend, ${WINDOW_TIMES}`;

/**
 * The page query by keyset (A36): rows after the cursor in `(figure, pool_id)` order with missing figures last, and
 * `limit + 1` rows so the caller learns whether another page follows. Every value is a parameter.
 */
export function discoverQuery(query: PoolListQuery, cursor: Cursor | undefined): { text: string; values: unknown[] } {
  const values: unknown[] = [query.timeframe];
  const param = (value: unknown, cast = ''): string => `$${values.push(value)}${cast}`;
  const where: string[] = [];
  const bounds = query as unknown as Record<string, string | undefined>;

  if (query.chain) where.push(`ch.caip2 = ${param(chainIdOf(query.chain))}`);
  for (const [name, expr] of RANGES) {
    const min = bounds[`min${name}`];
    const max = bounds[`max${name}`];
    if (min !== undefined) where.push(`${expr} >= ${param(min, '::numeric')}`);
    if (max !== undefined) where.push(`${expr} <= ${param(max, '::numeric')}`);
  }
  if (query.protocols) where.push(`pr.slug = ANY(${param(query.protocols, '::text[]')})`);
  if (query.variants) where.push(`v.slug = ANY(${param(query.variants, '::text[]')})`);
  if (query.launchpads) where.push(`l.slug = ANY(${param(query.launchpads, '::text[]')})`);
  if (query.tags?.length) where.push(`c.tags @> ${param(query.tags, '::text[]')}`);
  if (query.hasHook) where.push('c.has_hook');

  const [column, type] = SORTS[query.sort];
  const asc = query.direction === 'asc';
  if (cursor) {
    const { value, id } = cursor;
    const idAfter = `c.pool_id > ${param(id, '::bigint')}`;
    if (value === null) where.push(`(${column} IS NULL AND ${idAfter})`);
    else {
      const at = param(value, `::${type}`);
      where.push(`(${column} ${asc ? '>' : '<'} ${at} OR (${column} = ${at} AND ${idAfter}) OR ${column} IS NULL)`);
    }
  }
  const limit = param(query.limit + 1);
  return {
    text: `SELECT ${CARD_COLUMNS}, ${WINDOW_COLUMNS}, ${column}::text AS sort_value
FROM market.pool_cards c ${CARD_JOINS}
  LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = $1
${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
ORDER BY ${column} ${asc ? 'ASC' : 'DESC'} NULLS LAST, c.pool_id
LIMIT ${limit}`,
    values,
  };
}
