// `GET /v1/pools` and `GET /v1/pools/facets`: the Discover list and what its filters can be set to. Every figure is
// one the API stored; a request never counts pools or calls upstream.
import * as z from '../builders.ts';
import { chainSlug, count, decimal, measured, percent, poolIdentitySchema, sourceStampSchema, tokenRefSchema, unixSeconds, usd } from '../common.ts';

export const POOL_TAGS = ['new', 'dynamic-fee', 'rwa'] as const;
/** Discover shows `all` only in 0.1; Top, New and Trending wait for their own decisions. */
export const POOL_TABS = ['all'] as const;
export const POOL_SORTS = ['tvl', 'volume', 'fees', 'apr', 'price', 'marketCap', 'fdv', 'age'] as const;
export const POOL_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'] as const;
export const POOL_PAGE_LIMIT = 100;
export const minuteWindowSchema = /* @__PURE__ */ z.object({
  startsAt: unixSeconds,
  endsAt: unixSeconds,
}).refine(({ startsAt, endsAt }) => startsAt % 60 === 0 && startsAt <= endsAt, 'invalid minute window')
  .meta({ description: 'When present, this timeframe uses calendar minutes including the partial head minute. Both bounds are inclusive Unix seconds, not a rolling cutoff.' });
export const POOL_PROTOCOLS = ['uniswap', 'pancake', 'aerodrome', 'ramses', 'meteora', 'raydium', 'metric'] as const;

/**
 * How the base token's supply is read, all on chain: total supply from the ERC-20 `totalSupply`
 * or the SPL mint; circulating as total less burnt and less the reviewed lock and vesting registry. `exclusions` is
 * the version of that registry the token was checked against, null until a maintainer checked it; while it is null,
 * circulating supply, market cap and circulating percent are `unavailable`, never total supply in disguise.
 */
export const supplySourceSchema = /* @__PURE__ */ z.object({
  method: z.enum(['erc20-total-supply', 'spl-mint-supply']).meta({ description: 'How total supply is read on chain: the ERC-20 totalSupply or the SPL mint supply.' }),
  exclusions: z.string().min(1).max(64).nullable().meta({ description: 'The version of the reviewed lock and vesting registry circulating supply was computed with; null until the token was reviewed, and circulating figures are unavailable until then.' }),
});

/** Every figure not read from our chain data, by field name: where and when it was obtained. */
export const figureSourcesSchema = /* @__PURE__ */ z
  .record(z.string().min(1).max(40), sourceStampSchema)
  .refine((figures) => Object.keys(figures).length <= 64, 'too many figures')
  .meta({ description: 'Field name to the source and time of each figure not read from our chain data; a field absent here is read from chain data.' });

/** The fields of a pool row. Picked by the shapes that show part of a pool; `poolSummarySchema` adds its rules. */
export const poolSummaryObject = /* @__PURE__ */ z.object({
  identity: poolIdentitySchema.meta({ description: 'The pool\'s identity: the five parts of its path.' }),
  base: tokenRefSchema.meta({ description: 'The token the pool\'s price is of.' }),
  quote: tokenRefSchema.meta({ description: 'The token the pool\'s price is in.' }),
  /** The pool's fee in percent, for example `0.05`. */
  feePercent: percent.meta({ description: 'The pool\'s swap fee in percent, for example 0.05.' }),
  /** The step of the pool's price grid: a tick spacing or a bin step. Null for a pool that has none. */
  spacing: z.object({
      kind: z.enum(['tick-spacing', 'bin-step']).meta({ description: 'A tick spacing (concentrated pools) or a bin step (bin pools).' }),
      value: z.number().int().positive().meta({ description: 'The spacing in ticks, or the bin step in basis points.' }),
    }).nullable().meta({ description: 'The step of the pool\'s price grid, a tick spacing or a bin step; null for a pool without a grid.' }),
  /** The launchpad the base token came from, when it is known. */
  launchpad: z.object({ id: z.string().min(1).max(32).meta({ description: 'The launchpad\'s slug, as the launchpads filter takes it.' }), name: z.string().min(1).max(64).meta({ description: 'The launchpad\'s display name.' }) }).nullable().meta({ description: 'The launchpad the base token came from; null when unknown.' }),
  /** The hook contract of the pool, on a protocol that has hooks. Null when the pool has none. */
  hook: z.object({ address: z.string().min(1).max(64).meta({ description: 'The hook contract\'s address.' }) }).nullable().meta({ description: 'The pool\'s hook contract; null when it has none.' }),
  tags: z.array(z.enum(POOL_TAGS)).max(4).meta({ description: 'Labels of the pool: new, dynamic fee, real-world asset.' }),
  createdAt: measured(unixSeconds).meta({ description: 'When the pool was created, in Unix seconds.' }),
  /** When the base token itself was created, which is before or at the pool's creation. */
  tokenCreatedAt: measured(unixSeconds).meta({ description: 'When the base token was created, in Unix seconds; at or before the pool\'s creation.' }),
  /** The price of the base token in USD. */
  priceUsd: usd.meta({ description: 'The base token\'s price in US dollars.' }),
  minuteWindow: minuteWindowSchema.optional(),
  priceChangePercent: percent.meta({ description: 'The change of the price over the timeframe, in percent.' }),
  /** Circulating supply at that price; FDV is total supply at it. Both read on chain (`sources.supply`). */
  marketCapUsd: usd.meta({ description: 'Circulating supply at the price, in US dollars; unavailable until the supply was reviewed.' }),
  marketCapChangePercent: percent.meta({ description: 'The change of the market cap over the timeframe, in percent.' }),
  fdvUsd: usd.meta({ description: 'Total supply at the price (fully diluted value), in US dollars.' }),
  /** The circulating supply as a part of the total supply, in percent. */
  circulatingPercent: percent.meta({ description: 'Circulating supply as a part of total supply, in percent.' }),
  tvlUsd: usd.meta({ description: 'The liquidity the pool holds, in US dollars.' }),
  /** The change of the liquidity over the requested timeframe, in percent. */
  tvlChangePercent: percent.meta({ description: 'The change of the liquidity over the timeframe, in percent.' }),
  /** Volume and fees over the requested timeframe, and each against the timeframe before it. */
  volumeUsd: usd.meta({ description: 'Swap volume over the timeframe, in US dollars.' }),
  volumeChangePercent: percent.meta({ description: 'Volume against the timeframe before it, in percent.' }),
  feesUsd: usd.meta({ description: 'Swap fees over the timeframe, in US dollars.' }),
  feesChangePercent: percent.meta({ description: 'Fees against the timeframe before it, in percent.' }),
  /** Those fees over the liquidity, as a yearly rate, and that against the timeframe before it. */
  feeAprPercent: percent.meta({ description: 'Fees over the liquidity as a yearly rate, in percent.' }),
  feeAprChangePercent: percent.meta({ description: 'The fee APR against the timeframe before it, in percent.' }),
  /** Prices over the requested timeframe, oldest first. The last one is `priceUsd`. */
  trend: measured(z.array(decimal).min(2).max(64)).meta({ description: 'Prices over the timeframe, oldest first, for a sparkline; the last is priceUsd.' }),
  sources: z.object({ supply: supplySourceSchema, figures: figureSourcesSchema }).meta({ description: 'How figures of the row were obtained.' }),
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

export const poolSummarySchema = /* @__PURE__ */ poolSummaryObject.superRefine(circulatingNeedsReview).meta({ description: 'A pool as a row of the list shows it, over the asked timeframe. A circulating figure is unavailable until the base token supply was reviewed.' });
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
  items: z.array(poolSummarySchema).max(POOL_PAGE_LIMIT).meta({ description: 'The pools of this page, in the asked order.' }),
  /** The cursor of the next page, or null on the last one. */
  nextCursor: z.string().max(512).nullable().meta({ description: 'The cursor of the next page, or null on the last page.' }),
  /** True when the query stopped at its cap on rows scanned; the cursor continues it. */
  truncated: z.boolean().meta({ description: 'True when the query stopped at its cap on rows scanned; the cursor continues it.' }),
  /** How many pools the query matches, when the API has that figure stored; null when not. Never counted live. */
  total: count.nullable().meta({ description: 'How many pools match, when that figure is stored; null otherwise. Never counted per request.' }),
  asOf: unixSeconds.meta({ description: 'When the stored figures were computed, in Unix seconds.' }),
}).meta({ description: 'A page of the pool list.' });

export const poolListQuerySchema = /* @__PURE__ */ z.object({
  tab: z.enum(POOL_TABS).default('all').meta({ description: 'The list to show; only `all` in this version.' }),
  chain: chainSlug.optional().meta({ description: 'Only pools on this chain; every chain when left out.' }),
  timeframe: z.enum(POOL_TIMEFRAMES).default('1d').meta({ description: 'The timeframe volume, fees, changes and the trend are over.' }),
  sort: z.enum(POOL_SORTS).default('tvl').meta({ description: 'The figure the list is ordered by.' }),
  direction: z.enum(['asc', 'desc']).default('desc').meta({ description: 'Ascending or descending order.' }),
  cursor: z.string().max(512).optional().meta({ description: 'The nextCursor of the previous page.' }),
  limit: z.coerce.number().int().min(1).max(POOL_PAGE_LIMIT).default(25).meta({ description: 'How many pools per page.' }),
  /** Filters. Each narrows the list and changes no figure; either end of a range may be left out. */
  minMarketCapUsd: bound.meta({ description: 'Lowest market cap in US dollars.' }),
  maxMarketCapUsd: bound.meta({ description: 'Highest market cap in US dollars.' }),
  minTvlUsd: bound.meta({ description: 'Lowest liquidity in US dollars.' }),
  maxTvlUsd: bound.meta({ description: 'Highest liquidity in US dollars.' }),
  minVolumeUsd: bound.meta({ description: 'Lowest volume over the timeframe in US dollars.' }),
  maxVolumeUsd: bound.meta({ description: 'Highest volume over the timeframe in US dollars.' }),
  minFeesUsd: bound.meta({ description: 'Lowest fees over the timeframe in US dollars.' }),
  maxFeesUsd: bound.meta({ description: 'Highest fees over the timeframe in US dollars.' }),
  minAprPercent: bound.meta({ description: 'Lowest fee APR in percent.' }),
  maxAprPercent: bound.meta({ description: 'Highest fee APR in percent.' }),
  minFeePercent: bound.meta({ description: 'Lowest swap fee in percent.' }),
  maxFeePercent: bound.meta({ description: 'Highest swap fee in percent.' }),
  minPriceChangePercent: bound.meta({ description: 'Lowest price change over the timeframe in percent; may be negative.' }),
  maxPriceChangePercent: bound.meta({ description: 'Highest price change over the timeframe in percent; may be negative.' }),
  // A pool's age is asked in minutes: a new pool is minutes old, and a filter in hours could not find it.
  minPoolAgeMinutes: bound.meta({ description: 'Youngest pool age in minutes.' }),
  maxPoolAgeMinutes: bound.meta({ description: 'Oldest pool age in minutes.' }),
  minTokenAgeHours: bound.meta({ description: 'Youngest base token age in hours.' }),
  maxTokenAgeHours: bound.meta({ description: 'Oldest base token age in hours.' }),
  minSpacing: bound.meta({ description: 'Smallest tick spacing or bin step.' }),
  maxSpacing: bound.meta({ description: 'Largest tick spacing or bin step.' }),
  protocols: list(z.enum(POOL_PROTOCOLS)).optional().meta({ description: 'Only these protocols, comma-separated.' }),
  /** Pool versions or types as a pool identity names them, for example `v3` or `dlmm`. */
  variants: list(slug).optional().meta({ description: 'Only these pool versions or types, comma-separated, for example v3,dlmm.' }),
  launchpads: list(slug).optional().meta({ description: 'Only base tokens from these launchpads, comma-separated.' }),
  tags: list(z.enum(POOL_TAGS)).optional().meta({ description: 'Only pools with these labels, comma-separated.' }),
  hasHook: z.enum(['true']).optional().meta({ description: 'Only pools with a hook, when `true`.' }),
});

/** Facets answer for a chain and a tab only: the stored counts, before any filter. */
export const poolFacetsQuerySchema = /* @__PURE__ */ poolListQuerySchema.pick({ tab: true, chain: true });

/** `GET /v1/pools/facets`: what a filter can be set to, with how many pools each choice has. */
export const poolFacetsSchema = /* @__PURE__ */ z.object({
  protocols: z.array(z.object({ id: z.enum(POOL_PROTOCOLS), count })).max(POOL_PROTOCOLS.length).meta({ description: 'Each protocol with its number of pools.' }),
  variants: z.array(z.object({ id: z.string().max(32), count })).max(64).meta({ description: 'Each pool version or type with its number of pools.' }),
  launchpads: z.array(z.object({ id: z.string().max(32), name: z.string().max(64), count })).max(64).meta({ description: 'Each launchpad with its number of pools.' }),
  tags: z.array(z.object({ id: z.enum(POOL_TAGS), count })).max(POOL_TAGS.length).meta({ description: 'Each label with its number of pools.' }),
  hooked: count.meta({ description: 'The number of pools with a hook.' }),
  total: count.meta({ description: 'The number of pools on the chain and tab.' }),
  asOf: unixSeconds.meta({ description: 'When the counts were stored, in Unix seconds.' }),
}).meta({ description: 'What each filter of the pool list can be set to, with how many pools each choice has, before any filter.' });

export type PoolPage = z.infer<typeof poolPageSchema>;
export type PoolFacets = z.infer<typeof poolFacetsSchema>;
export type PoolListQuery = z.infer<typeof poolListQuerySchema>;
export type PoolSort = (typeof POOL_SORTS)[number];
export type PoolTimeframe = (typeof POOL_TIMEFRAMES)[number];
export type PoolProtocol = (typeof POOL_PROTOCOLS)[number];
export type PoolTab = (typeof POOL_TABS)[number];
