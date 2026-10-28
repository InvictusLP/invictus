// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. The pool list of `GET /v1/pools`, as the web prototype needs it (WP-97). The brief that owns the real shape
// (WP-38) replaces this file; nothing outside the web app and its mock API may rely on it until then.
import { createPoolIdentity } from '@/internal/core';
import { z } from 'zod';

/** An exact number as text: digits, an optional sign and an optional fraction. Never a floating-point number. */
export const decimal = /* @__PURE__ */ z.string().regex(/^-?\d+(\.\d+)?$/, 'not a decimal string');
/** A point in time, in whole seconds since 1970. */
export const unixSeconds = /* @__PURE__ */ z.number().int().nonnegative();

/**
 * A value with the state it was delivered in. A value that is missing has no `value` field at all, so it cannot be
 * read as zero. The names follow `pipeline/answer.ts`; `disputed` is added when a list shows it.
 */
export const measured = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('ok'), value, observedAt: unixSeconds }),
    z.object({ status: z.literal('stale'), value, observedAt: unixSeconds }),
    z.object({ status: z.literal('unavailable'), reason: z.string().min(1).max(200) }),
    z.object({ status: z.literal('unknown') }),
  ]);

const poolIdentitySchema = /* @__PURE__ */ z
  .object({
    chain: z.string(),
    protocol: z.string(),
    variant: z.string(),
    deployment: z.string(),
    poolKey: z.object({ kind: z.enum(['address', 'id', 'account']), value: z.string() }),
  })
  .refine(
    (input) => {
      try {
        createPoolIdentity(input as Parameters<typeof createPoolIdentity>[0]);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'not a pool identity' },
  );

const tokenSchema = /* @__PURE__ */ z.object({
  symbol: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  /** The token's contract or mint on the pool's chain. Null for a chain's native asset, which has none. */
  address: z.string().min(1).max(64).nullable(),
  logoUrl: z.string().nullable(),
});

export const POOL_TAGS = ['new', 'dynamic-fee', 'rwa'] as const;
export const POOL_TABS = ['all', 'top', 'trending', 'new'] as const;
export const POOL_SORTS = ['tvl', 'volume', 'fees', 'apr', 'price', 'marketCap', 'fdv', 'age'] as const;
export const POOL_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'] as const;
export const POOL_PAGE_LIMIT = 100;
export const POOL_PROTOCOLS = ['uniswap', 'pancake', 'aerodrome', 'ramses', 'meteora', 'raydium'] as const;

export const poolSummarySchema = /* @__PURE__ */ z.object({
  identity: poolIdentitySchema,
  base: tokenSchema,
  quote: tokenSchema,
  /** The pool's fee in percent, for example `0.05`. */
  feePercent: measured(decimal),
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
  priceUsd: measured(decimal),
  priceChangePercent: measured(decimal),
  /** The base token's circulating supply, and its total supply, at that price. */
  marketCapUsd: measured(decimal),
  marketCapChangePercent: measured(decimal),
  fdvUsd: measured(decimal),
  /** The circulating supply as a part of the total supply, in percent. */
  circulatingPercent: measured(decimal),
  tvlUsd: measured(decimal),
  /** The change of the liquidity over the requested timeframe, in percent. */
  tvlChangePercent: measured(decimal),
  /** Volume and fees over the requested timeframe. */
  volumeUsd: measured(decimal),
  /** The volume against the volume of the timeframe before it, in percent. */
  volumeChangePercent: measured(decimal),
  feesUsd: measured(decimal),
  /** The fees against the fees of the timeframe before it, in percent. */
  feesChangePercent: measured(decimal),
  /** Those fees over the liquidity, as a yearly rate. */
  feeAprPercent: measured(decimal),
  /** That rate against the rate of the timeframe before it, in percent. */
  feeAprChangePercent: measured(decimal),
  /** Prices over the requested timeframe, oldest first. The last one is `priceUsd`. */
  trend: measured(z.array(decimal).min(2).max(64)),
});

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

export const poolPageSchema = /* @__PURE__ */ z.object({
  items: z.array(poolSummarySchema).max(POOL_PAGE_LIMIT),
  /** The cursor of the next page, or null on the last one. */
  nextCursor: z.string().nullable(),
  /** True when the query stopped at its cap on rows scanned; the cursor continues it. */
  truncated: z.boolean(),
  /**
   * How many pools the query matches in all, when that is a figure the API has stored; null when it is not. It is never
   * counted over the pools at request time (AGENTS.md, Cost).
   */
  total: z.number().int().nonnegative().nullable(),
  asOf: unixSeconds,
});

export const poolListQuerySchema = /* @__PURE__ */ z.object({
  tab: z.enum(POOL_TABS).default('all'),
  chain: z.string().optional(),
  timeframe: z.enum(POOL_TIMEFRAMES).default('1d'),
  sort: z.enum(POOL_SORTS).default('tvl'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(POOL_PAGE_LIMIT).default(25),
  /**
   * Filters. Each narrows the list; none of them changes a figure. A range has a least and a greatest value, either of
   * which may be left out. A list is written with commas between its items.
   */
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
  variants: list(z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)).optional(),
  launchpads: list(z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)).optional(),
  tags: list(z.enum(POOL_TAGS)).optional(),
  hasHook: z.enum(['true']).optional(),
});

const count = /* @__PURE__ */ z.number().int().nonnegative();

/**
 * `GET /v1/pools/facets`: what a filter can be set to, read from the pools there are, with how many pools each choice
 * has. It answers for a chain and a tab, before any other filter is applied.
 */
export const poolFacetsSchema = /* @__PURE__ */ z.object({
  protocols: z.array(z.object({ id: z.enum(POOL_PROTOCOLS), count })).max(POOL_PROTOCOLS.length),
  variants: z.array(z.object({ id: z.string(), count })).max(64),
  launchpads: z.array(z.object({ id: z.string(), name: z.string(), count })).max(64),
  tags: z.array(z.object({ id: z.enum(POOL_TAGS), count })).max(POOL_TAGS.length),
  hooked: count,
  total: count,
  asOf: unixSeconds,
});

/** What every failed request answers with. */
export const apiErrorSchema = /* @__PURE__ */ z.object({
  error: z.object({ code: z.string(), message: z.string(), retryAfterSeconds: z.number().int().positive().optional() }),
});

export type PoolSummary = z.infer<typeof poolSummarySchema>;
export type PoolPage = z.infer<typeof poolPageSchema>;
export type PoolFacets = z.infer<typeof poolFacetsSchema>;
export type PoolListQuery = z.infer<typeof poolListQuerySchema>;
export type PoolTab = (typeof POOL_TABS)[number];
export type PoolSort = (typeof POOL_SORTS)[number];
export type PoolTimeframe = (typeof POOL_TIMEFRAMES)[number];
export type PoolProtocol = (typeof POOL_PROTOCOLS)[number];
export type Measured<T> =
  | { status: 'ok'; value: T; observedAt: number }
  | { status: 'stale'; value: T; observedAt: number }
  | { status: 'unavailable'; reason: string }
  | { status: 'unknown' };
