// One pool for the workstation: `GET /v1/pools/{pool}`, its candles, depth, analytics, stats and range estimate.
// Every price of a pool is one base token in the quote token (the pair is oriented once on the server, D48); a price
// in US dollars says so in its name. Token amounts are base units at the decimals of `pool.base` and `pool.quote`.
import { createPoolIdentity } from '@invictus/core';
import { z } from 'zod';
import { caip2, count, decimal, measured, percent, units, unixSeconds, usd } from '../common.ts';
import { poolSummarySchema } from './pools.ts';

/** Candle buckets. No `1w` in 0.1 (owner). A pool advertises the ones its coverage offers in `intervals`. */
export const CANDLE_INTERVALS = ['1s', '5s', '15s', '30s', '1m', '5m', '15m', '30m', '1h', '4h', '1d'] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];
export const CANDLE_INTERVAL_SECONDS: Record<CandleInterval, number> = {
  '1s': 1,
  '5s': 5,
  '15s': 15,
  '30s': 30,
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14_400,
  '1d': 86_400,
};
export const SIBLING_LIMIT = 12;
/** What a candle's prices are in: the pool's quote token, or US dollars at the quote token's price of each bucket. */
export const CANDLE_UNITS = ['quote', 'usd'] as const;
export const CANDLE_LIMIT = 1000;
/** The most recent swaps a pool's live state carries (a ring of 50). */
export const SWAP_LIMIT = 50;
export const DEPTH_BIN_LIMIT = 200;

/** The five parts of a pool's path, as the API's routes name them. */
export const poolPathParamsSchema = /* @__PURE__ */ z.object({
  chain: caip2,
  protocol: z.string().min(1).max(32),
  variant: z.string().min(1).max(32),
  deployment: z.string().min(1).max(64),
  poolKey: z.string().min(1).max(96),
});

const POOL_KEY = /^(0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

/**
 * The identity of a pool from the five parts of its link. The kind of the key follows from its shape and its chain;
 * anything that does not make a valid identity fails, so a page answers "not found" instead of guessing.
 */
export const poolPathSchema = /* @__PURE__ */ z
  .array(z.string().max(160))
  .length(5)
  .transform((parts, context) => {
    const [chain = '', protocol = '', variant = '', deployment = '', value = ''] = parts.map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return '';
      }
    });
    if (!POOL_KEY.test(value)) {
      context.addIssue({ code: 'custom', message: 'not a pool key' });
      return z.NEVER;
    }
    const kind = chain.startsWith('solana:') ? 'account' : value.length === 66 ? 'id' : 'address';
    try {
      return createPoolIdentity({
        chain,
        protocol,
        variant,
        deployment,
        poolKey: { kind, value },
      } as Parameters<typeof createPoolIdentity>[0]);
    } catch {
      context.addIssue({ code: 'custom', message: 'not a pool identity' });
      return z.NEVER;
    }
  });

const TRUST_TIERS = ['trusted', 'community_verified', 'unknown', 'suspect'] as const;

/**
 * A token's category (ADR-0186), fixed when a quote is made: `pegged` when both sides are native, wrapped native or
 * stable; else by the other token's market cap (FDV when none): `high` from $500M, `mid` from $20M, `low` from $1M,
 * `micro` under it; `fresh` while its first pool is under 7 days old. It sets the swap fee and default slippage.
 */
export const TOKEN_CATEGORIES = ['pegged', 'high', 'mid', 'low', 'micro', 'fresh'] as const;
export type TokenCategory = (typeof TOKEN_CATEGORIES)[number];

/** The checks of a token's security feed (DI-006); a chain asks only the checks that exist on it. */
export const SECURITY_CHECKS = [
  'honeypot',
  'open-source',
  'proxy',
  'mintable',
  'owner-can-change-balance',
  'hidden-owner',
  'blacklist',
  'transfer-pausable',
  'freezable',
  'metadata-mutable',
  'transfer-fee',
  'transfer-hook',
] as const;

/** A check the feed did not answer is left out, never taken as passed; a missing answer never allows a trade. */
export const tokenSecuritySchema = /* @__PURE__ */ z.object({
  source: z.literal('goplus'),
  checks: z
    .array(z.object({ check: z.enum(SECURITY_CHECKS), risk: z.enum(['none', 'caution', 'danger']) }))
    .max(SECURITY_CHECKS.length),
  /**
   * What a buy and a sell pay the token itself, in percent. Unavailable reasons: `not-applicable` where the chain
   * has no such tax, `unread` where the measurement was not read.
   */
  buyTaxPercent: percent,
  sellTaxPercent: percent,
  holders: count.nullable(),
  topHoldersPercent: decimal.nullable(),
  lockedLiquidityPercent: decimal.nullable(),
});

/** Whether an action can be prepared on this pool now; a disabled one answers 409 `action_disabled` (ADR-0118). */
const actionGate = /* @__PURE__ */ z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(true) }),
  z.object({ enabled: z.literal(false), reason: z.string().min(1).max(200) }),
]);
export const POOL_ACTIONS = ['deposit', 'add', 'remove', 'claim-fees', 'rebalance', 'swap', 'limit-order'] as const;

export const poolDetailSchema = /* @__PURE__ */ z
  .object({
    /** The pool as a list row shows it, for the last day. */
    pool: poolSummarySchema,
    /** One base token in the quote token. */
    poolPrice: measured(decimal),
    /** The quote token's price in US dollars, from its reference route (D14). */
    quotePriceUsd: usd,
    /** The tokens the pool holds, in base units of each. */
    reserves: z.object({ base: measured(units), quote: measured(units) }),
    /** The base token's supply, in its base units, read on chain (`pool.sources.supply`). */
    supply: z.object({ total: measured(units), circulating: measured(units) }),
    liquidity: z.enum(['active', 'none']),
    /** Why the pair is the way round it is. Decided once on the server and never flipped by a view (D48). */
    orientation: z.object({ reason: z.string().min(1).max(160) }),
    trust: z.object({ base: z.enum(TRUST_TIERS), quote: z.enum(TRUST_TIERS) }),
    security: measured(tokenSecuritySchema),
    intervals: z.array(z.enum(CANDLE_INTERVALS)).min(1).max(CANDLE_INTERVALS.length),
    actions: z.record(z.enum(POOL_ACTIONS), actionGate),
    /** The other pools of the base token on this chain, the deepest first. */
    siblings: z.array(poolSummarySchema).max(SIBLING_LIMIT),
    asOf: unixSeconds,
  })
  .refine(
    (detail) => detail.pool.sources.supply.exclusions !== null || detail.supply.circulating.status === 'unavailable',
    { message: 'circulating supply has no checked review', path: ['supply', 'circulating'] },
  );

/**
 * One candle. A bucket with trades has its prices; one without trades, or whose data is missing, has none and is drawn
 * as a gap. In US dollars, a bucket whose quote token had no USD price is `missing` with `no-usd-price` (C-5), never
 * a candle at an invented price.
 */
export const candleSchema = /* @__PURE__ */ z.discriminatedUnion('kind', [
  z.object({
    time: unixSeconds,
    kind: z.literal('traded'),
    coverage: z.enum(['complete', 'partial']),
    basis: z.enum(['swap', 'provider']),
    open: decimal,
    high: decimal,
    low: decimal,
    close: decimal,
    volumeUsd: usd,
  }),
  z.object({ time: unixSeconds, kind: z.literal('no_trades'), coverage: z.literal('complete') }),
  z.object({
    time: unixSeconds,
    kind: z.literal('missing'),
    coverage: z.literal('missing'),
    reason: z.enum(['no-data', 'no-usd-price']),
  }),
]);

export const candleQuerySchema = /* @__PURE__ */ z.object({
  interval: z.enum(CANDLE_INTERVALS),
  /** Candles that open strictly before this time; the newest when it is left out. */
  before: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(CANDLE_LIMIT).default(500),
  unit: z.enum(CANDLE_UNITS).default('quote'),
});

export const candlePageSchema = /* @__PURE__ */ z
  .object({
    interval: z.enum(CANDLE_INTERVALS),
    /** What the prices are of, and in what: `quote` is `USD` for a page in US dollars. */
    subject: z.object({ base: z.string().max(64), quote: z.string().max(64) }),
    unit: z.enum(CANDLE_UNITS),
    /** For `unit=usd`: how much of the page has a USD price; `none` means every bucket is `missing`. Null in quote. */
    usdCoverage: z.enum(['complete', 'partial', 'none']).nullable(),
    /** Oldest first. */
    items: z.array(candleSchema).max(CANDLE_LIMIT),
    /** The `before` of the page of older candles, or null when the pool's history starts here. */
    older: unixSeconds.nullable(),
    asOf: unixSeconds,
  })
  .refine(
    (page) => page.unit !== 'usd' || page.usdCoverage !== 'none' || page.items.every((item) => item.kind !== 'traded'),
    {
      message: 'USD candles cannot have prices without USD coverage',
      path: ['items'],
    },
  )
  .refine((page) => (page.unit === 'quote') === (page.usdCoverage === null), {
    message: 'USD coverage must be null exactly for quote candles',
    path: ['usdCoverage'],
  });

/** `GET /v1/pools/{pool}/depth`: the pool's liquidity in price bins around its price. */
export const depthSchema = /* @__PURE__ */ z.object({
  grid: z.enum(['ticks', 'bins', 'none']),
  /** The pool price the bins were read at. */
  price: decimal,
  bins: z
    .array(z.object({ low: decimal, high: decimal, base: units, quote: units, valueUsd: usd }))
    .max(DEPTH_BIN_LIMIT),
  /** The bin the price is in, or null when the price is outside every bin or there are none. */
  active: count.nullable(),
  asOf: unixSeconds,
});

const dayValue = /* @__PURE__ */ z.object({ day: unixSeconds, value: usd });

/** `GET /v1/pools/{pool}/analytics`, read only when its panel opens. An unavailable day is drawn as a gap. */
export const poolAnalyticsSchema = /* @__PURE__ */ z.object({
  windowDays: z.number().int().positive().max(90),
  feeAprPercent: percent,
  volumeToTvl: measured(decimal),
  feesUsd: z.array(dayValue).max(90),
  volumeUsd: z.array(dayValue).max(90),
  asOf: unixSeconds,
});

/** The windows the trading of a pool is summed over, shortest first. No `6h` in 0.1 (owner). */
export const STATS_WINDOWS = ['5m', '1h', '24h'] as const;
export type StatsWindow = (typeof STATS_WINDOWS)[number];

/** A count that is known only within a range (ADR-0103): distinct traders, where the chain does not say exactly. */
const countRange = /* @__PURE__ */ z
  .object({ low: count, high: count })
  .refine((range) => range.low <= range.high, 'low above high');

/** `GET /v1/pools/{pool}/stats`. A window longer than the pool's life is unavailable, never a partial figure. */
export const poolStatsSchema = /* @__PURE__ */ z.object({
  windows: z
    .array(
      z.object({
        window: z.enum(STATS_WINDOWS),
        priceChangePercent: percent,
        swaps: measured(z.object({ total: count, buys: count })),
        volumeUsd: usd,
        /** What buys took out of the pool less what sells put in, in US dollars: positive when buyers led. */
        netFlowUsd: usd,
      }),
    )
    .length(STATS_WINDOWS.length)
    .refine((windows) => windows.every((window, index) => window.window === STATS_WINDOWS[index]), {
      message: 'statistics windows must match STATS_WINDOWS in order',
    }),
  volatilityPercent: percent,
  /** The liquidity within 2% of the price, in US dollars. */
  activeTvlUsd: usd,
  /** Distinct traders of the last day, as a range (C-12); unavailable where the source does not say who swapped. */
  traders24h: measured(countRange),
  asOf: unixSeconds,
});

export const rangeEstimateQuerySchema = /* @__PURE__ */ z.object({
  low: decimal,
  high: decimal,
  lookbackDays: z.coerce.number().int().min(1).max(90).default(30),
});

/** `GET /v1/pools/{pool}/range-estimate`: how a range would have done over a past window. Always an estimate. */
export const rangeEstimateSchema = /* @__PURE__ */ z.object({
  low: decimal,
  high: decimal,
  lookbackDays: z.number().int().positive().max(90),
  label: z.literal('estimate from past data'),
  inRangePercent: percent,
  feeAprPercent: percent,
  versusHoldPercent: percent,
  asOf: unixSeconds,
});

/** A swap or a liquidity change of the pool. `base` and `quote` are base units of each token. */
export const swapSchema = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(96),
  time: unixSeconds,
  side: z.enum(['buy', 'sell', 'add', 'remove']),
  price: decimal,
  base: units,
  quote: units,
  valueUsd: usd,
  /** Who swapped, shortened by the client; null when the chain does not say. */
  trader: z.string().max(64).nullable(),
  txHash: z.string().min(1).max(128),
});

export type PoolDetail = z.infer<typeof poolDetailSchema>;
export type Candle = z.infer<typeof candleSchema>;
export type CandlePage = z.infer<typeof candlePageSchema>;
export type Depth = z.infer<typeof depthSchema>;
export type PoolAnalytics = z.infer<typeof poolAnalyticsSchema>;
export type PoolStats = z.infer<typeof poolStatsSchema>;
export type RangeEstimate = z.infer<typeof rangeEstimateSchema>;
export type Swap = z.infer<typeof swapSchema>;
export type TokenSecurity = z.infer<typeof tokenSecuritySchema>;
