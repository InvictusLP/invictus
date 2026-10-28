// `GET /v1/search`: pools by pair or by address, largest first. Pure: the same market, scenario, query and `now` give
// the same answer.
import { type SearchHit, type SearchResult, searchQuerySchema, searchResultSchema } from '@/internal/schemas/public';
import { type PoolDefinition, snapshot } from '../data/pools.ts';
import type { MockResponse, Scenario } from './pools.ts';

const fail = (status: number, code: string, message: string): MockResponse => ({
  status,
  body: { error: { code, message } },
});

/** An address or an id is long and has no space or slash: it is looked up whole, never as a part of a name. */
const looksLikeAddress = (text: string) => /^(0x[0-9a-fA-F]{40,64}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(text);
const same = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);

/** How well a pair matches a text, lower is better; null when it does not. */
const pairRank = (pool: PoolDefinition, text: string): number | null => {
  const base = pool.base.symbol.toLowerCase();
  const quote = pool.quote.symbol.toLowerCase();
  const [first, second] = text.split(/[\s/-]+/).filter(Boolean);
  if (first && second) return base.startsWith(first) && quote.startsWith(second) ? 0 : null;
  if (base === text) return 0;
  if (base.startsWith(text)) return 1;
  if (quote === text || quote.startsWith(text)) return 2;
  return base.includes(text) ? 3 : null;
};

export const searchPools = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return fail(500, 'internal', 'The search could not be run.');
  if (scenario === 'error-429') return fail(429, 'rate_limited', 'Too many requests.');
  const parsed = searchQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return fail(400, 'bad_request', 'The query is not valid.');
  const text = parsed.data.q.trim();

  type Found = { pool: PoolDefinition; matched: SearchHit['matched']; rank: number };
  const found = (scenario === 'empty' ? [] : market).flatMap((pool): Found[] => {
    if (text === '') return [{ pool, matched: 'pair', rank: 0 }];
    if (looksLikeAddress(text)) {
      if (same(pool.identity.poolKey.value, text)) return [{ pool, matched: 'pool', rank: 0 }];
      const token = [pool.base.address, pool.quote.address].some((address) => address !== null && same(address, text));
      return token ? [{ pool, matched: 'token', rank: 1 }] : [];
    }
    const rank = pairRank(pool, text.toLowerCase());
    return rank === null ? [] : [{ pool, matched: 'pair', rank }];
  });

  const pools: SearchHit[] = found
    // The day gives the liquidity and the APR; the hour gives the volume.
    .map((hit) => ({ ...hit, row: snapshot(hit.pool, now, '1d'), hour: snapshot(hit.pool, now, '1h') }))
    // The better match first, then the larger pool; the key breaks a tie, so the order is the same every time.
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const [tvlA, tvlB] = [a.row.tvlUsd, b.row.tvlUsd].map((tvl) => (tvl.status === 'ok' ? Number(tvl.value) : -1));
      return (tvlB ?? 0) - (tvlA ?? 0) || a.pool.identity.poolKey.value.localeCompare(b.pool.identity.poolKey.value);
    })
    .slice(0, parsed.data.limit)
    .map(({ row, hour, matched }) => ({
      identity: row.identity,
      base: row.base,
      quote: row.quote,
      feePercent: row.feePercent,
      spacing: row.spacing,
      launchpad: row.launchpad,
      hook: row.hook,
      tags: row.tags,
      priceUsd: row.priceUsd,
      createdAt: row.createdAt,
      tokenCreatedAt: row.tokenCreatedAt,
      marketCapUsd: row.marketCapUsd,
      tvlUsd: row.tvlUsd,
      volumeUsd: hour.volumeUsd,
      feeAprPercent: row.feeAprPercent,
      matched,
    }));
  const body: SearchResult = { pools, asOf: now };
  return { status: 200, body: searchResultSchema.parse(body), ...(scenario === 'slow' ? { delayMs: 2500 } : {}) };
};
