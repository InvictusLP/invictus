// One pool for the workstation: `GET /v1/pools/{pool}`, its candles, depth, analytics, stats and range estimate.
// Every price of a pool is one base token in the quote token (the pair is oriented once on the server); a price
// in US dollars says so in its name. Token amounts are base units at the decimals of `pool.base` and `pool.quote`.
import { chainIdOf, createPoolIdentity } from '@invictus/core';
import * as z from '../builders.ts';
import { chainSlug, count, decimal, measured, percent, units, unixSeconds, usd } from '../common.ts';
import { figureSourcesSchema, minuteWindowSchema, poolSummarySchema } from './pools.ts';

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
  chain: chainSlug.meta({ description: 'The pool\'s chain by its slug, for example base.' }),
  protocol: z.string().min(1).max(32).meta({ description: 'The protocol, for example uniswap.' }),
  variant: z.string().min(1).max(32).meta({ description: 'The protocol version or pool type, for example v3.' }),
  deployment: z.string().min(1).max(64).meta({ description: 'The deployment of the variant on the chain.' }),
  poolKey: z.string().min(1).max(96).meta({ description: 'The pool\'s address, id or account within its deployment.' }),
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
    const slug = chainSlug.safeParse(chain);
    if (!slug.success) {
      context.addIssue({ code: 'custom', message: 'not a chain' });
      return z.NEVER;
    }
    const kind = slug.data === 'solana' ? 'account' : value.length === 66 ? 'id' : 'address';
    try {
      // Validated as the CAIP-2 identity it is inside; handed on under the slug the wire uses.
      const identity = createPoolIdentity({
        chain: chainIdOf(slug.data),
        protocol,
        variant,
        deployment,
        poolKey: { kind, value },
      } as Parameters<typeof createPoolIdentity>[0]);
      const { protocol: p, variant: v, deployment: d, poolKey: k } = identity;
      return { chain: slug.data, protocol: p, variant: v, deployment: d, poolKey: k };
    } catch {
      context.addIssue({ code: 'custom', message: 'not a pool identity' });
      return z.NEVER;
    }
  });

const TRUST_TIERS = ['trusted', 'community_verified', 'unknown', 'suspect'] as const;

/**
 * A token's category, fixed when a quote is made: `pegged` when both sides are native, wrapped native or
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

/** Who answered a check or a figure: a provider, or our own simulation of a sell. */
export const SECURITY_SOURCES = ['goplus', 'rugcheck', 'honeypot', 'geckoterminal', 'simulation'] as const;
export type SecuritySource = (typeof SECURITY_SOURCES)[number];
const securitySource = /* @__PURE__ */ z.enum(SECURITY_SOURCES).meta({ description: 'Who answered: a security provider, or our own simulation.' });

/** A security figure with the source that answered it; where it is not read, the whole figure is null. */
const sourcedFigure = <T extends z.ZodType>(value: T) => z.strictObject({ source: securitySource, value });

/** A tax: sourced when read; when unavailable (not applicable or not read) nobody answered, so it has no source. */
const taxFigure = /* @__PURE__ */ z.union([
  z.strictObject({ source: securitySource, value: percent }),
  z.strictObject({ source: z.null(), value: z.strictObject({ status: z.literal('unavailable'), reason: z.string().min(1).max(200) }) }),
]);

/**
 * A check the feed did not answer is left out, never taken as passed; a missing answer never allows a trade. Each
 * check, tax and holder figure names its own source, so one provider can be replaced for one check.
 */
export const tokenSecuritySchema = /* @__PURE__ */ z.object({
  checks: z
    .array(
      z.object({
        check: z.enum(SECURITY_CHECKS).meta({ description: 'The property checked, for example honeypot or mint authority.' }),
        risk: z.enum(['none', 'caution', 'danger']).meta({ description: 'What the answer means for a holder: none, caution or danger.' }),
        source: securitySource,
      }),
    )
    .max(SECURITY_CHECKS.length)
    .meta({ description: 'The checks that were answered; a check not answered is left out, never taken as passed.' }),
  /**
   * What a buy and a sell pay the token itself, in percent. Unavailable reasons: `not-applicable` where the chain
   * has no such tax, `unread` where the measurement was not read.
   */
  buyTaxPercent: taxFigure.meta({ description: 'What a buy pays the token itself, in percent, with its source; unavailable where the chain has no such tax or it was not read.' }),
  sellTaxPercent: taxFigure.meta({ description: 'What a sell pays the token itself, in percent, with its source; unavailable where the chain has no such tax or it was not read.' }),
  holders: sourcedFigure(count).nullable().meta({ description: 'How many addresses hold the token, with its source; null when not read.' }),
  topHoldersPercent: sourcedFigure(decimal).nullable().meta({ description: 'The part of supply the largest holders own, as the source counts them, in percent; null when not read.' }),
  lockedLiquidityPercent: sourcedFigure(decimal).nullable().meta({ description: 'The part of the token\'s liquidity that is locked, in percent; null when not read.' }),
});

/** Whether an action can be prepared on this pool now; a disabled one answers 409 `action_disabled`. */
const actionGate = /* @__PURE__ */ z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(true) }),
  z.object({ enabled: z.literal(false), reason: z.string().min(1).max(200) }),
]);
export const POOL_ACTIONS = ['deposit', 'add', 'remove', 'claim-fees', 'rebalance', 'swap', 'limit-order'] as const;

export const poolDetailSchema = /* @__PURE__ */ z
  .object({
    /** The pool as a list row shows it, for the last day. */
    pool: poolSummarySchema.meta({ description: 'The pool as a list row shows it, for the last day.' }),
    /** One base token in the quote token. */
    poolPrice: measured(decimal).meta({ description: 'One base token in the quote token.' }),
    /** The quote token's price in US dollars, from its reference route. */
    quotePriceUsd: usd.meta({ description: 'The quote token\'s price in US dollars, from its reference route.' }),
    /** The tokens the pool holds, in base units of each. */
    reserves: z.object({ base: measured(units), quote: measured(units) }).meta({ description: 'The tokens the pool holds, in base units of each.' }),
    /** The base token's supply, in its base units, read on chain (`pool.sources.supply`). */
    supply: z.object({ total: measured(units), circulating: measured(units) }).meta({ description: 'The base token\'s supply, in its base units, read on chain (`pool.sources.supply`).' }),
    liquidity: z.enum(['active', 'none']).meta({ description: '`none` when the pool holds no liquidity, so it has no price to trade or chart.' }),
    /** Why the pair is the way round it is. Decided once on the server and never flipped by a view. */
    orientation: z.object({ reason: z.string().min(1).max(160) }).meta({ description: 'Why the pair is the way round it is. Decided once on the server and never flipped by a view.' }),
    trust: z.object({ base: z.enum(TRUST_TIERS), quote: z.enum(TRUST_TIERS) }).meta({ description: 'How far each token is trusted: trusted, community_verified, unknown or suspect.' }),
    security: measured(tokenSecuritySchema).meta({ description: 'The base token\'s security checks, taxes and holder figures.' }),
    intervals: z.array(z.enum(CANDLE_INTERVALS)).min(1).max(CANDLE_INTERVALS.length).meta({ description: 'The candle intervals this pool offers.' }),
    actions: z.record(z.enum(POOL_ACTIONS), actionGate).meta({ description: 'Each action with whether it can be prepared on this pool now, and why not when it cannot.' }),
    /** The other pools of the base token on this chain, the deepest first. */
    siblings: z.array(poolSummarySchema).max(SIBLING_LIMIT).meta({ description: 'The other pools of the base token on this chain, the deepest first.' }),
    /** The figures of the detail itself not read from our chain data, by field name. */
    sources: figureSourcesSchema,
    asOf: unixSeconds.meta({ description: 'When the detail was read, in Unix seconds.' }),
  })
  .refine(
    (detail) => detail.pool.sources.supply.exclusions !== null || detail.supply.circulating.status === 'unavailable',
    { message: 'circulating supply has no checked review', path: ['supply', 'circulating'] },
  )
  .meta({ description: 'One pool: its tokens, price, liquidity, checks, and which actions can be prepared on it now.' });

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
]).meta({ description: 'One candle. A bucket without trades or data has no prices and is drawn as a gap, never at an invented price.' });

export const candleQuerySchema = /* @__PURE__ */ z.object({
  interval: z.enum(CANDLE_INTERVALS).meta({ description: 'The candle bucket, from 1s to 1d; a pool lists the ones it offers in intervals.' }),
  /** Candles that open strictly before this time; the newest when it is left out. */
  before: z.coerce.number().int().nonnegative().optional().meta({ description: 'Only candles that open strictly before this Unix time in seconds; the newest when left out.' }),
  limit: z.coerce.number().int().min(1).max(CANDLE_LIMIT).default(500).meta({ description: 'How many candles at most.' }),
  unit: z.enum(CANDLE_UNITS).default('quote').meta({ description: 'Prices in the pool\'s quote token, or in US dollars.' }),
});

export const candlePageSchema = /* @__PURE__ */ z
  .object({
    interval: z.enum(CANDLE_INTERVALS),
    /** What the prices are of, and in what: `quote` is `USD` for a page in US dollars. */
    subject: z.object({ base: z.string().max(64), quote: z.string().max(64) }).meta({ description: 'What the prices are of, and in what: `quote` is `USD` for a page in US dollars.' }),
    unit: z.enum(CANDLE_UNITS),
    /** For `unit=usd`: how much of the page has a USD price; `none` means every bucket is `missing`. Null in quote. */
    usdCoverage: z.enum(['complete', 'partial', 'none']).nullable().meta({ description: 'For `unit=usd`: how much of the page has a USD price; `none` means every bucket is `missing`. Null in quote.' }),
    /** Oldest first. */
    items: z.array(candleSchema).max(CANDLE_LIMIT).meta({ description: 'Oldest first.' }),
    /** The `before` of the page of older candles, or null when the pool's history starts here. */
    older: unixSeconds.nullable().meta({ description: 'The `before` of the page of older candles, or null when the pool\'s history starts here.' }),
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
  })
  .meta({ description: 'A page of candles of one pool, oldest first.' });

/** `GET /v1/pools/{pool}/depth`: the pool's liquidity in price bins around its price. */
export const depthSchema = /* @__PURE__ */ z.object({
  grid: z.enum(['ticks', 'bins', 'none']),
  /** The pool price the bins were read at. */
  price: decimal.meta({ description: 'The pool price the bins were read at.' }),
  bins: z
    .array(z.object({ low: decimal, high: decimal, base: units, quote: units, valueUsd: usd }))
    .max(DEPTH_BIN_LIMIT),
  /** The bin the price is in, or null when the price is outside every bin or there are none. */
  active: count.nullable().meta({ description: 'The bin the price is in, or null when the price is outside every bin or there are none.' }),
  asOf: unixSeconds,
}).meta({ description: 'The pool\'s liquidity in price bins around its price.' });

const dayValue = /* @__PURE__ */ z.object({ day: unixSeconds, value: usd });

/** `GET /v1/pools/{pool}/analytics`, read only when its panel opens. An unavailable day is drawn as a gap. */
export const poolAnalyticsSchema = /* @__PURE__ */ z.object({
  windowDays: z.number().int().positive().max(90),
  feeAprPercent: percent,
  volumeToTvl: measured(decimal),
  feesUsd: z.array(dayValue).max(90),
  volumeUsd: z.array(dayValue).max(90),
  asOf: unixSeconds,
}).meta({ description: 'The pool\'s daily fees and volume; a day without a value has measured status unavailable with a reason.' });

/** The windows the trading of a pool is summed over, shortest first. No `6h` in 0.1 (owner). */
export const STATS_WINDOWS = ['5m', '1h', '24h'] as const;
export type StatsWindow = (typeof STATS_WINDOWS)[number];

/** A count known within a range: distinct traders, where the chain does not say exactly. An exact count is `low = high`. */
const countRange = /* @__PURE__ */ z
  .object({ low: count, high: count })
  .refine((range) => range.low <= range.high, 'low above high');

/** `GET /v1/pools/{pool}/stats`. A window longer than the pool's life is unavailable, never a partial figure. */
export const poolStatsSchema = /* @__PURE__ */ z.object({
  windows: z
    .array(
      z.object({
        window: z.enum(STATS_WINDOWS),
        minuteWindow: minuteWindowSchema.optional(),
        priceChangePercent: percent,
        swaps: measured(z.object({ total: count, buys: count })),
        volumeUsd: usd,
        /** What buys took out of the pool less what sells put in, in US dollars: positive when buyers led. */
        netFlowUsd: usd.meta({ description: 'What buys took out of the pool less what sells put in, in US dollars: positive when buyers led.' }),
      }),
    )
    .length(STATS_WINDOWS.length)
    .refine((windows) => windows.every((window, index) => window.window === STATS_WINDOWS[index]), {
      message: 'statistics windows must match STATS_WINDOWS in order',
    }),
  volatilityPercent: percent,
  /** The liquidity within 2% of the price, in US dollars. */
  activeTvlUsd: usd.meta({ description: 'The liquidity within 2% of the price, in US dollars.' }),
  /** Distinct traders of the last day, as a range (C-12); unavailable where the source does not say who swapped. */
  traders24h: measured(countRange).meta({ description: 'Distinct traders of the last day, as a range (an exact count has low equal to high); unavailable where the source does not say who swapped.' }),
  asOf: unixSeconds,
}).meta({ description: 'The pool\'s trading summed over each window, shortest first; a window longer than the pool\'s life is unavailable.' });

export const rangeEstimateQuerySchema = /* @__PURE__ */ z.object({
  low: decimal.meta({ description: 'The lower price of the range: one base token in the quote token.' }),
  high: decimal.meta({ description: 'The upper price of the range: one base token in the quote token.' }),
  lookbackDays: z.coerce.number().int().min(1).max(90).default(30).meta({ description: 'How many past days the range is replayed over.' }),
});

/** `GET /v1/pools/{pool}/range-estimate`: how a range would have done over a past window. Always an estimate. */
export const rangeEstimateSchema = /* @__PURE__ */ z.object({
  low: decimal.meta({ description: 'The lower price of the range as asked: one base token in the quote token.' }),
  high: decimal.meta({ description: 'The upper price of the range as asked: one base token in the quote token.' }),
  lookbackDays: z.number().int().positive().max(90).meta({ description: 'How many past days the range was replayed over.' }),
  label: z.literal('estimate from past data').meta({ description: 'Always `estimate from past data`: show it beside the figures, which are not a forecast.' }),
  inRangePercent: percent.meta({ description: 'The part of the window the price spent inside the range, in percent.' }),
  feeAprPercent: percent.meta({ description: 'The fees a position in the range would have earned, as a yearly rate on its value, in percent.' }),
  versusHoldPercent: percent.meta({ description: 'The result of the position against holding the same tokens over the window, in percent; negative when holding did better.' }),
  asOf: unixSeconds.meta({ description: 'When the estimate was computed, in Unix seconds.' }),
}).meta({ description: 'How a price range would have done over a past window. An estimate from past data, not a forecast.' });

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
  trader: z.string().max(64).nullable().meta({ description: 'Who swapped, shortened by the client; null when the chain does not say.' }),
  txHash: z.string().min(1).max(128),
}).meta({ description: 'A swap or a liquidity change of the pool, in base units of each token.' });

export type PoolDetail = z.infer<typeof poolDetailSchema>;
export type Candle = z.infer<typeof candleSchema>;
export type CandlePage = z.infer<typeof candlePageSchema>;
export type Depth = z.infer<typeof depthSchema>;
export type PoolAnalytics = z.infer<typeof poolAnalyticsSchema>;
export type PoolStats = z.infer<typeof poolStatsSchema>;
export type RangeEstimate = z.infer<typeof rangeEstimateSchema>;
export type RangeEstimateQuery = z.infer<typeof rangeEstimateQuerySchema>;
export type Swap = z.infer<typeof swapSchema>;
export type TokenSecurity = z.infer<typeof tokenSecuritySchema>;
export type PoolPathIdentity = z.infer<typeof poolPathSchema>;
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];
