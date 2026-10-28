// `GET /v1/pools` and `GET /v1/pools/facets`: the Discover list and what its filters can be set to. Every figure is
// one the API stored; a request never counts pools or calls upstream.
import { z } from 'zod';
import { caip2, count, decimal, measured, percent, poolIdentitySchema, tokenRefSchema, unixSeconds, usd } from '../common.ts';

export const POOL_TAGS = ['new', 'dynamic-fee', 'rwa'] as const;
/** Discover shows `all` only in 0.1 (owner, D-4); Top, New and Trending wait for their own decisions. */
export const POOL_TABS = ['all'] as const;
export const POOL_SORTS = ['tvl', 'volume', 'fees', 'apr', 'price', 'marketCap', 'fdv', 'age'] as const;
export const POOL_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'] as const;
export const POOL_PAGE_LIMIT = 100;
export const POOL_PROTOCOLS = ['uniswap', 'pancake', 'aerodrome', 'ramses', 'meteora', 'raydium'] as const;

/**
 * How the base token's supply is read, all on chain (owner, 2026-10-26): total supply from the ERC-20 `totalSupply`
 * or the SPL mint; circulating as total less burnt and less the reviewed lock and vesting registry. `exclusions` is
 * the version of that registry the token was checked against, null until a maintainer checked it; while it is null,
 * circulating supply, market cap and circulating percent are `unavailable`, never total supply in disguise.
 */
export const supplySourceSchema = /* @__PURE__ */ z.object({
  method: z.enum(['erc20-total-supply', 'spl-mint-supply']),
  exclusions: z.string().min(1).max(64).nullable(),
});

/** The fields of a pool row. Picked by the shapes that show part of a pool; `poolSummarySchema` adds its rules. */
export const poolSummaryObject = /* @__PURE__ */ z.object({
  identity: poolIdentitySchema,
  base: tokenRefSchema,
  quote: tokenRefSchema,
  /** The pool's fee in percent, for example `0.05`. */
  feePercent: percent,
  /** The step of the pool's price grid: a tick spacing or a bin step. Null for a pool that has none. */
  spacing: z.object({ kind: z.enum(['tick-spacing', 'bin-step']), value: z.number().int().positive() }).nullable(),
  /** The launchpad the base token came from, when it is known. */
  launchpad: z.object({ id: z.string().min(1).max(32), name: z.string().min(1).max(64) }).nullable(),
  /** The hook contract of the pool, on a protocol that has hooks. Null when the pool has none. */
  hook: z.object({ address: z.string().min(1).max(64) }).nullable(),
  tags: z.array(z.enum(POOL_TAGS)).max(4),
  createdAt: measured(unixSeconds),
  /** When the base token itself was created, which is before or at the pool's creation. */
  tokenCreatedAt: measured(unixSeconds),
  /** The price of the base token in USD. */
  priceUsd: usd,
  priceChangePercent: percent,
  /** Circulating supply at that price; FDV is total supply at it. Both read on chain (`sources.supply`). */
  marketCapUsd: usd,
  marketCapChangePercent: percent,
  fdvUsd: usd,
  /** The circulating supply as a part of the total supply, in percent. */
  circulatingPercent: percent,
  tvlUsd: usd,
  /** The change of the liquidity over the requested timeframe, in percent. */
  tvlChangePercent: percent,
  /** Volume and fees over the requested timeframe, and each against the timeframe before it. */
  volumeUsd: usd,
  volumeChangePercent: percent,
  feesUsd: usd,
  feesChangePercent: percent,
  /** Those fees over the liquidity, as a yearly rate, and that against the timeframe before it. */
  feeAprPercent: percent,
  feeAprChangePercent: percent,
  /** Prices over the requested timeframe, oldest first. The last one is `priceUsd`. */
  trend: measured(z.array(decimal).min(2).max(64)),
  sources: z.object({ supply: supplySourceSchema }),
});

/** A circulating figure is unavailable until the token's exclusions were checked (`supplySourceSchema`). */
export function circulatingNeedsReview(
  row: { sources: { supply: { exclusions: string | null } } } & Partial<
    Record<'marketCapUsd' | 'marketCapChangePercent' | 'circulatingPercent', { status: string }>
  >,
  context: z.RefinementCtx,
): void {
  if (row.sources.supply.exclusions !== null) return;
  for (const field of ['marketCapUsd', 'marketCapChangePercent', 'circulatingPercent'] as const)
    if (row[field] && row[field].status !== 'unavailable')
      context.addIssue({ code: 'custom', path: [field], message: 'circulating supply has no checked review' });
}

export const poolSummarySchema = /* @__PURE__ */ poolSummaryObject.superRefine(circulatingNeedsReview);
export type PoolSummary = z.infer<typeof poolSummarySchema>;

/** One end of a range a user typed: an exact number as text, with at most 18 digits before the point and 6 after. */
const bound = /* @__PURE__ */ z
  .string()
  .regex(/^-?\d{1,18}(\.\d{1,6})?$/)
  .optional();

/** A list in a query string: its items, with commas between them. At most 32 of them. */
function list<T extends z.ZodType<unknown, string>>(item: T) {
  return z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(item).max(32));
}
const slug = /* @__PURE__ */ z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);

export const poolPageSchema = /* @__PURE__ */ z.object({
  items: z.array(poolSummarySchema).max(POOL_PAGE_LIMIT),
  /** The cursor of the next page, or null on the last one. */
  nextCursor: z.string().max(512).nullable(),
  /** True when the query stopped at its cap on rows scanned; the cursor continues it. */
  truncated: z.boolean(),
  /** How many pools the query matches, when the API has that figure stored; null when not. Never counted live. */
  total: count.nullable(),
  asOf: unixSeconds,
});

export const poolListQuerySchema = /* @__PURE__ */ z.object({
  tab: z.enum(POOL_TABS).default('all'),
  chain: caip2.optional(),
  timeframe: z.enum(POOL_TIMEFRAMES).default('1d'),
  sort: z.enum(POOL_SORTS).default('tvl'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(POOL_PAGE_LIMIT).default(25),
  /** Filters. Each narrows the list and changes no figure; either end of a range may be left out. */
  minMarketCapUsd: bound,
  maxMarketCapUsd: bound,
  minTvlUsd: bound,
  maxTvlUsd: bound,
  minVolumeUsd: bound,
  maxVolumeUsd: bound,
  minFeesUsd: bound,
  maxFeesUsd: bound,
  minAprPercent: bound,
  maxAprPercent: bound,
  minFeePercent: bound,
  maxFeePercent: bound,
  minPriceChangePercent: bound,
  maxPriceChangePercent: bound,
  // A pool's age is asked in minutes: a new pool is minutes old, and a filter in hours could not find it.
  minPoolAgeMinutes: bound,
  maxPoolAgeMinutes: bound,
  minTokenAgeHours: bound,
  maxTokenAgeHours: bound,
  minSpacing: bound,
  maxSpacing: bound,
  protocols: list(z.enum(POOL_PROTOCOLS)).optional(),
  /** Pool versions or types as a pool identity names them, for example `v3` or `dlmm`. */
  variants: list(slug).optional(),
  launchpads: list(slug).optional(),
  tags: list(z.enum(POOL_TAGS)).optional(),
  hasHook: z.enum(['true']).optional(),
});

/** Facets answer for a chain and a tab only: the stored counts, before any filter (owner, O-2). */
export const poolFacetsQuerySchema = /* @__PURE__ */ poolListQuerySchema.pick({ tab: true, chain: true });

/** `GET /v1/pools/facets`: what a filter can be set to, with how many pools each choice has. */
export const poolFacetsSchema = /* @__PURE__ */ z.object({
  protocols: z.array(z.object({ id: z.enum(POOL_PROTOCOLS), count })).max(POOL_PROTOCOLS.length),
  variants: z.array(z.object({ id: z.string().max(32), count })).max(64),
  launchpads: z.array(z.object({ id: z.string().max(32), name: z.string().max(64), count })).max(64),
  tags: z.array(z.object({ id: z.enum(POOL_TAGS), count })).max(POOL_TAGS.length),
  hooked: count,
  total: count,
  asOf: unixSeconds,
});

export type PoolPage = z.infer<typeof poolPageSchema>;
export type PoolFacets = z.infer<typeof poolFacetsSchema>;
export type PoolListQuery = z.infer<typeof poolListQuerySchema>;
export type PoolSort = (typeof POOL_SORTS)[number];
export type PoolTimeframe = (typeof POOL_TIMEFRAMES)[number];
export type PoolProtocol = (typeof POOL_PROTOCOLS)[number];
