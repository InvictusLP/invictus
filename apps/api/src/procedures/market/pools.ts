import { POOL_PROTOCOLS, POOL_TAGS, type PoolFacets } from '@invictus/contracts';
import { chainIdOf } from '@invictus/core';
import { type Ctx, handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { discoverQuery, SORTS } from '../../reads/discover.ts';
import { decodeCursor, encodeCursor } from '../../reads/keyset.ts';
import { type CardRow, poolSummary } from '../../reads/pool-card.ts';

const MAX_AGE_SECONDS = 5;
/** Cache-aside sources have no revision: the version is the TTL epoch. */
const epoch = ({ clock }: Ctx): string => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000)));
const policy = { maxAgeSeconds: MAX_AGE_SECONDS, staleWhileRevalidateSeconds: 30, version: epoch };

type PoolRow = CardRow & { sort_value: string | null };

const COUNTS = `
SELECT d.total, d.facets, extract(epoch FROM d.as_of)::bigint AS as_of
FROM market.directory_counts d
LEFT JOIN network.chains c USING (chain_no)
WHERE d.tab = $2 AND c.caip2 IS NOT DISTINCT FROM $1::text`;

const LAUNCHPADS = 'SELECT slug, name FROM asset.launchpads';

/** True when the query narrows the list, so the stored total of the whole tab no longer answers it. */
const filtered = (query: Record<string, unknown>): boolean =>
  Object.entries(query).some(
    ([key, value]) => value !== undefined && /^(min|max|protocols|variants|launchpads|tags|hasHook)/.test(key),
  );

/** The Discover list: stored cards and windows, a page at a time by keyset. */
export const listPools = handler(
  'listPools',
  async ({ services, settings, clock, log }: Ctx, { query }) => {
    let cursor: ReturnType<typeof decodeCursor>;
    if (query.cursor !== undefined) {
      cursor = decodeCursor(query.cursor, query.sort, SORTS[query.sort][1]);
      if (!cursor) throw new AppError(400, 'invalid_input', 'Invalid cursor');
    }
    const sql = discoverQuery(query, cursor);
    const { rows } = await services.pool.query<PoolRow>(sql.text, sql.values).catch((error: unknown) => {
      // A cursor value of the right shape can still be no value (a date that does not exist): the caller's, not ours.
      if (cursor && (error as { code?: string }).code?.startsWith('22'))
        throw new AppError(400, 'invalid_input', 'Invalid cursor');
      throw error;
    });
    const page = rows.slice(0, query.limit);
    const now = Math.floor(clock.now() / 1000);
    const fresh = { now, staleAfter: settings()['api.market'].staleAfterSeconds };
    const items = page.flatMap((row) => {
      const item = poolSummary(row, fresh);
      if (!item) log.warn({ pool: row.pool_id }, 'pool left out: a token has no symbol, name or decimals');
      return item ? [item] : [];
    });
    const last = page.at(-1);
    let total: number | null = null;
    if (!filtered(query)) {
      const counts = await services.pool.query<{ total: number }>(COUNTS, [
        query.chain ? chainIdOf(query.chain) : null,
        query.tab,
      ]);
      total = counts.rows[0]?.total ?? null;
    }
    return {
      items,
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(query.sort, { value: last.sort_value, id: last.pool_id })
          : null,
      truncated: false,
      total,
      asOf: page.length > 0 ? Math.min(...page.map((row) => Number(row.as_of))) : now,
    };
  },
  policy,
);

type CountsRow = { total: number; facets: Record<string, unknown>; as_of: string };

const tally = (value: unknown): Record<string, number> =>
  value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => Number.isInteger(entry[1])))
    : {};

/**
 * The stored counts. `facets` holds `protocols`, `variants`, `launchpads` and `tags` as slug-to-count maps and
 * `hooked` as a count; a slug the registry does not know is left out.
 */
function facets(row: CountsRow, launchpads: readonly { slug: string; name: string }[]): PoolFacets {
  const { facets: stored } = row;
  // A count the worker has not stored is absent, never zero: the answer waits for a complete row.
  if (!Number.isInteger(stored.hooked)) throw new AppError(503, 'unavailable', 'The counts are not complete yet');
  const protocols = tally(stored.protocols);
  const tags = tally(stored.tags);
  const launchpadCounts = tally(stored.launchpads);
  return {
    protocols: POOL_PROTOCOLS.flatMap((id) => (id in protocols ? [{ id, count: protocols[id] as number }] : [])),
    variants: Object.entries(tally(stored.variants)).map(([id, count]) => ({ id, count })),
    launchpads: launchpads.flatMap(({ slug, name }) =>
      slug in launchpadCounts ? [{ id: slug, name, count: launchpadCounts[slug] as number }] : [],
    ),
    tags: POOL_TAGS.flatMap((id) => (id in tags ? [{ id, count: tags[id] as number }] : [])),
    hooked: stored.hooked as number,
    total: row.total,
    asOf: Number(row.as_of),
  };
}

/** What each filter can be set to, from the counts the worker stored. */
export const getPoolFacets = handler(
  'getPoolFacets',
  async ({ services }: Ctx, { query }): Promise<Output<'getPoolFacets'>> => {
    const [counts, launchpads] = await Promise.all([
      services.pool.query<CountsRow>(COUNTS, [query.chain ? chainIdOf(query.chain) : null, query.tab]),
      services.pool.query<{ slug: string; name: string }>(LAUNCHPADS),
    ]);
    const row = counts.rows[0];
    if (!row) throw new AppError(503, 'unavailable', 'No counts are stored for this chain and tab yet');
    return facets(row, launchpads.rows);
  },
  policy,
);
