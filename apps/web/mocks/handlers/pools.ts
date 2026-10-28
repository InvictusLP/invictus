// `GET /v1/pools`: one page of the pool list, filtered by tab and chain, sorted, and paged by a cursor (the last sort
// value plus the pool's key), as docs/web-api.md describes. It reads the generated market and never changes it.

import { base64urlnopad } from '@scure/base';
import {
  type PoolFacets,
  type PoolListQuery,
  type PoolPage,
  type PoolSummary,
  poolFacetsSchema,
  poolListQuerySchema,
  poolPageSchema,
} from '@/internal/schemas/public';
import { type PoolDefinition, snapshot, TIMEFRAME_SECONDS } from '../data/pools.ts';

export const SCENARIOS = [
  'healthy',
  'degraded',
  'empty',
  'slow',
  'error-500',
  'error-429',
  'hostile',
  // What the pool workstation meets (WP-44): a stretch of candles with no data, a pool with no liquidity, a live stream
  // that loses a delta now and then, and one that is down. Every other endpoint answers them as `healthy`.
  'pool-gaps',
  'pool-drained',
  'live-drops',
  'live-down',
  // Who the account of the rewards pages is (WP-100); every other endpoint answers them as `healthy`.
  'rewards-new',
  'rewards-top',
  'rewards-far',
  'rewards-unlisted',
  'rewards-short',
  // What an operation the user confirmed meets (WP-98: completed, failed, left unclear): it reverts, it is dropped at
  // its deadline, or it stays pending. `healthy` confirms and finalizes it.
  'operations-fail',
  'operations-drop',
  'operations-stuck',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export type MockResponse = { status: number; body: unknown; delayMs?: number; headers?: Record<string, string> };

const DAY = 86_400;
const keyOf = (pool: PoolSummary) =>
  [pool.identity.chain, pool.identity.protocol, pool.identity.variant, pool.identity.poolKey.value].join('/');

/** The value a pool is sorted by, as a number of its smallest unit, or null when the value is missing. */
const sortValue = (pool: PoolSummary, sort: string): bigint | null => {
  const field = {
    tvl: pool.tvlUsd,
    volume: pool.volumeUsd,
    fees: pool.feesUsd,
    price: pool.priceUsd,
    marketCap: pool.marketCapUsd,
    fdv: pool.fdvUsd,
    apr: pool.feeAprPercent,
  }[sort];
  if (sort === 'age') return pool.createdAt.status === 'exact' ? BigInt(pool.createdAt.value) : null;
  if (!field || (field.status !== 'exact' && field.status !== 'stale')) return null;
  const [whole = '0', fraction = ''] = field.value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0').slice(0, 6));
};

const inTab = (pool: PoolSummary, tab: string, now: number, span: number) => {
  const tvl = sortValue(pool, 'tvl') ?? 0n;
  const volume = sortValue(pool, 'volume') ?? 0n;
  if (tab === 'top') return tvl >= 5_000_000n * 1_000_000n;
  // Trending: trading at a rate above 60% of the liquidity a day.
  if (tab === 'trending') return volume * BigInt(DAY) * 10n > tvl * BigInt(span) * 6n;
  if (tab === 'new') return pool.createdAt.status === 'exact' && now - pool.createdAt.value < 7 * DAY;
  return true;
};

/** What a degraded upstream looks like: some values stale, some missing, each in its own state and never as zero. */
const degrade = (pool: PoolSummary, index: number, now: number): PoolSummary => {
  const stale = <T>(field: { status: string; value?: T }) =>
    field.status === 'exact'
      ? { status: 'stale' as const, value: field.value as T, observedAt: now - 60 * (2 + (index % 9)) }
      : field;
  if (index % 5 === 1) return { ...pool, priceUsd: stale(pool.priceUsd) as PoolSummary['priceUsd'] };
  if (index % 5 === 2)
    return {
      ...pool,
      volumeUsd: { status: 'unavailable', reason: 'The volume source did not answer.' },
      feesUsd: { status: 'unavailable', reason: 'Fees are computed from volume, which is missing.' },
      feeAprPercent: { status: 'unavailable', reason: 'The APR is computed from fees, which are missing.' },
    };
  if (index % 5 === 3)
    return {
      ...pool,
      tvlUsd: { status: 'unavailable', reason: 'Not read yet.' },
      feeAprPercent: { status: 'unavailable', reason: 'Not read yet.' },
      marketCapUsd: { status: 'unavailable', reason: 'Not read yet.' },
    };
  if (index % 5 === 4)
    return {
      ...pool,
      createdAt: { status: 'unavailable', reason: 'Not read yet.' },
      priceChangePercent: { status: 'unavailable', reason: 'Not read yet.' },
    };
  return pool;
};

const HOSTILE = ['<img src=x onerror=alert(1)>', '‮DCSU', 'A'.repeat(64), '𝕌𝕊𝔻ℂ', 'ETH\u0000', '  ', "';DROP TABLE"];

const encodeCursor = (value: bigint | null, key: string) =>
  base64urlnopad.encode(new TextEncoder().encode(JSON.stringify([value === null ? null : value.toString(), key])));

const decodeCursor = (cursor: string): { value: bigint | null; key: string } | null => {
  try {
    const [value, key] = JSON.parse(new TextDecoder().decode(base64urlnopad.decode(cursor))) as [string | null, string];
    return typeof key === 'string' ? { value: value === null ? null : BigInt(value), key } : null;
  } catch {
    return null;
  }
};

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Content Too Large',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

/** A failed answer as RFC 9457 problem details, the shape every error of the contract has (`problemSchema`). */
export const error = (status: number, code: string, message: string, retryAfterSeconds?: number): MockResponse => ({
  status,
  body: {
    type: 'about:blank',
    title: TITLES[status] ?? 'Error',
    status,
    detail: message,
    code,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  },
  headers: {
    'content-type': 'application/problem+json',
    ...(retryAfterSeconds ? { 'retry-after': String(retryAfterSeconds) } : {}),
  },
});

/** A number as text in millionths, so two exact numbers are compared without a floating-point step. */
const micros = (text: string): bigint => {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = text.replace('-', '').split('.');
  const units = BigInt(whole + fraction.padEnd(6, '0').slice(0, 6));
  return negative ? -units : units;
};

/** The exact value of a figure in millionths, or null when it did not arrive. */
const figure = (value: { status: string; value?: string | number }): bigint | null =>
  (value.status === 'exact' || value.status === 'stale') && value.value !== undefined
    ? micros(String(value.value))
    : null;

/** True when a figure is inside a range. A figure that is missing is inside no range that has an end. */
const within = (value: bigint | null, min: string | undefined, max: string | undefined) => {
  if (min === undefined && max === undefined) return true;
  if (value === null) return false;
  return (min === undefined || value >= micros(min)) && (max === undefined || value <= micros(max));
};

/** The chain of the request: the part of a query that says which pools are looked at, before any filter. */
const inScope = (pool: PoolDefinition, query: PoolListQuery) =>
  !query.chain || query.chain.split(',').includes(pool.identity.chain);

/** The filters that are answered by what does not change about a pool. */
const passesDefinition = (pool: PoolDefinition, query: PoolListQuery) =>
  (!query.protocols?.length || query.protocols.some((name) => name === pool.identity.protocol)) &&
  (!query.variants?.length || query.variants.includes(pool.identity.variant)) &&
  (!query.launchpads?.length || (pool.launchpad !== null && query.launchpads.includes(pool.launchpad.id))) &&
  (!query.hasHook || pool.hook !== null);

/** The filters that are answered by a pool's figures. */
const passesFigures = (pool: PoolSummary, query: PoolListQuery, now: number) => {
  // An age in millionths of a unit of `seconds` seconds, from a time of creation in seconds.
  const age = (created: PoolSummary['createdAt'], seconds: bigint) =>
    created.status === 'exact' || created.status === 'stale'
      ? (BigInt(now - created.value) * 1_000_000n) / seconds
      : null;
  return (
    within(figure(pool.marketCapUsd), query.minMarketCapUsd, query.maxMarketCapUsd) &&
    within(figure(pool.tvlUsd), query.minTvlUsd, query.maxTvlUsd) &&
    within(figure(pool.volumeUsd), query.minVolumeUsd, query.maxVolumeUsd) &&
    within(figure(pool.feesUsd), query.minFeesUsd, query.maxFeesUsd) &&
    within(figure(pool.feeAprPercent), query.minAprPercent, query.maxAprPercent) &&
    within(figure(pool.feePercent), query.minFeePercent, query.maxFeePercent) &&
    within(figure(pool.priceChangePercent), query.minPriceChangePercent, query.maxPriceChangePercent) &&
    within(age(pool.createdAt, 60n), query.minPoolAgeMinutes, query.maxPoolAgeMinutes) &&
    within(age(pool.tokenCreatedAt, 3600n), query.minTokenAgeHours, query.maxTokenAgeHours) &&
    within(pool.spacing ? BigInt(pool.spacing.value) * 1_000_000n : null, query.minSpacing, query.maxSpacing) &&
    (!query.tags?.length || query.tags.every((tag) => pool.tags.includes(tag)))
  );
};

/**
 * `GET /v1/pools/facets`: what the filters can be set to for a chain and a tab, counted from the pools there are, so a
 * filter never offers a choice that no pool has.
 */
export const listFacets = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The filters could not be read.');
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
  const parsed = poolListQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return error(400, 'bad_request', 'The query is not valid.');
  const query = parsed.data;
  const span = TIMEFRAME_SECONDS[query.timeframe];
  const pools = (scenario === 'empty' ? [] : market)
    .filter((pool) => inScope(pool, query))
    .map((pool) => ({ pool, row: snapshot(pool, now, query.timeframe) }))
    .filter(({ row }) => inTab(row, query.tab, now, span));

  const tally = <T>(keys: (item: (typeof pools)[number]) => (T | null)[], id: (key: T) => string) => {
    const counts = new Map<string, { key: T; count: number }>();
    for (const item of pools)
      for (const key of keys(item)) {
        if (key === null) continue;
        const entry = counts.get(id(key)) ?? { key, count: 0 };
        entry.count += 1;
        counts.set(id(key), entry);
      }
    return [...counts.values()].sort((a, b) => b.count - a.count || id(a.key).localeCompare(id(b.key)));
  };
  const body: PoolFacets = {
    protocols: tally(({ pool }) => [pool.identity.protocol], String).map(({ key, count }) => ({
      id: key as PoolFacets['protocols'][number]['id'],
      count,
    })),
    variants: tally(({ pool }) => [pool.identity.variant], String).map(({ key, count }) => ({ id: key, count })),
    launchpads: tally(
      ({ pool }) => [pool.launchpad],
      (launchpad) => launchpad.id,
    ).map(({ key, count }) => ({ ...key, count })),
    tags: tally(({ row }) => row.tags, String).map(({ key, count }) => ({ id: key, count })),
    hooked: pools.filter(({ pool }) => pool.hook !== null).length,
    total: pools.length,
    asOf: now,
  };
  return { status: 200, body: poolFacetsSchema.parse(body) };
};

/** Answers one request. Pure: the same market, scenario, query and `now` give the same response. */
export const listPools = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The pool list could not be read.');
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
  const parsed = poolListQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return error(400, 'bad_request', 'The query is not valid.');
  const query = parsed.data;
  const after = query.cursor ? decodeCursor(query.cursor) : undefined;
  if (after === null) return error(400, 'bad_cursor', 'The cursor is not valid.');

  const sign = query.direction === 'asc' ? 1 : -1;
  const span = TIMEFRAME_SECONDS[query.timeframe];
  const rows = (scenario === 'empty' ? [] : market)
    .filter((pool) => inScope(pool, query) && passesDefinition(pool, query))
    .map((pool) => snapshot(pool, now, query.timeframe))
    .filter((pool) => inTab(pool, query.tab, now, span) && passesFigures(pool, query, now))
    .map((pool, index) => (scenario === 'degraded' ? degrade(pool, index, now) : pool))
    .map((pool) => ({ pool, value: sortValue(pool, query.sort), key: keyOf(pool) }))
    // A missing value sorts last in both directions; the key breaks ties, so the order is total and a page is stable.
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return a.value === b.value ? a.key.localeCompare(b.key) : a.value === null ? 1 : -1;
      if (a.value !== b.value) return a.value < b.value ? -sign : sign;
      return a.key.localeCompare(b.key);
    });

  const start = after ? rows.findIndex((row) => row.key === after.key) + 1 : 0;
  const page = rows.slice(start, start + query.limit);
  const lastRow = page[page.length - 1];
  const body: PoolPage = {
    items: page.map(({ pool }, index) => ({
      ...pool,
      ...(scenario === 'hostile'
        ? {
            base: {
              ...pool.base,
              symbol: HOSTILE[index % HOSTILE.length] ?? 'X',
              name: HOSTILE[(index + 1) % HOSTILE.length] ?? 'X',
            },
          }
        : {}),
    })),
    nextCursor: lastRow && start + query.limit < rows.length ? encodeCursor(lastRow.value, lastRow.key) : null,
    truncated: false,
    // The mock counts its small market; the real API answers a stored figure, or null.
    total: rows.length,
    asOf: now,
  };
  // Every payload is checked against its shape before it is sent, so the mock cannot drift from the contract.
  return { status: 200, body: poolPageSchema.parse(body), ...(scenario === 'slow' ? { delayMs: 2500 } : {}) };
};
