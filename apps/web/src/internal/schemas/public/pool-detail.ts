// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. One pool for the workstation: `GET /v1/pools/{pool}`, its candles, its depth, its analytics and the range
// estimate, as the web prototype needs them (WP-44, WP-56, decision D55). The real shapes are fixed by WP-11 and WP-38;
// nothing outside the web app and its mock API may rely on this file until then. Every price of a pool is the price of
// one base token in the quote token (the pair is oriented once on the server, D48); a price in US dollars says so in
// its name.
import { createPoolIdentity } from '@/internal/core';
import { z } from 'zod';
import { decimal, measured, poolSummarySchema, unixSeconds } from './pools.ts';

/** Supported candle buckets. A pool advertises its measured coverage; the preview offers every bucket. */
export const CANDLE_INTERVALS = ['1s', '5s', '15s', '30s', '1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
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
  '1w': 604_800,
};
/** The most sibling pools a pool's detail lists. */
export const SIBLING_LIMIT = 12;
/** What a candle's prices are in: the pool's quote token, or US dollars at the quote token's price of each bucket. */
export const CANDLE_UNITS = ['quote', 'usd'] as const;
/** The most candles one request returns (docs/web-api.md). */
export const CANDLE_LIMIT = 1000;
/** The most recent swaps a pool's live state carries (WP-52: a ring of 50). */
export const SWAP_LIMIT = 50;
/** The most price bins a depth answer carries. */
export const DEPTH_BIN_LIMIT = 200;

const POOL_KEY = /^(0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

/**
 * The identity of a pool from the five parts of its link (`lib/routes.ts`): chain, protocol, variant, deployment and
 * the pool's own key. The kind of the key follows from its shape and its chain; anything that does not make a valid
 * identity fails, so a page answers "not found" instead of guessing.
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
 * A token's category (ADR-0186), fixed when a quote is made and kept with it: `pegged` when both sides are the chain's
 * native coin, its wrapped form or a stable coin; else by the other token's market cap (FDV when none): `high` from
 * $500M, `mid` from $20M, `low` from $1M, `micro` under it; `fresh` while its first pool is under 7 days old. It sets
 * the swap fee and the default slippage (ADR-0189).
 */
export const TOKEN_CATEGORIES = ['pegged', 'high', 'mid', 'low', 'micro', 'fresh'] as const;

/**
 * The checks of a token's security feed (DI-006: GoPlus beside INVICTUS's own buy-and-sell simulation). A chain asks
 * only the checks that exist on it: the EVM ones of a contract (`token_security/{chain}`), the Solana ones of a mint
 * (`solana/token_security`: its mint, freeze, metadata, balance authorities, transfer fee and hook). GoPlus covers
 * Ethereum, BSC, Base, Robinhood, Arc and Solana; HyperEVM is not covered (checked 2026-10-22).
 */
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

/**
 * A token's security as GoPlus reports it (owner, 2026-10-22: a GoPlus card in the token metrics). Each check is
 * `none`, `caution` or `danger`; a check GoPlus did not answer is left out, never taken as passed. A missing answer
 * never allows a trade: the simulation decides (DI-006).
 */
export const tokenSecuritySchema = /* @__PURE__ */ z.object({
  source: z.literal('goplus'),
  checks: z
    .array(z.object({ check: z.enum(SECURITY_CHECKS), risk: z.enum(['none', 'caution', 'danger']) }))
    .max(SECURITY_CHECKS.length),
  /** What a buy and a sell pay the token itself, in percent; null where the chain has no such tax or it is unread. */
  buyTaxPercent: decimal.nullable(),
  sellTaxPercent: decimal.nullable(),
  holders: z.number().int().nonnegative().nullable(),
  /** The part of the supply the ten largest holders hold, in percent. */
  topHoldersPercent: decimal.nullable(),
  /** The part of the pool's liquidity that is locked or burnt, in percent; null when unknown. */
  lockedLiquidityPercent: decimal.nullable(),
});

export const poolDetailSchema = /* @__PURE__ */ z.object({
  /** The pool as a list row shows it, for the last day. */
  pool: poolSummarySchema,
  /** One base token in the quote token. */
  poolPrice: measured(decimal),
  /** The quote token's price in US dollars, from its reference route (D14). */
  quotePriceUsd: measured(decimal),
  /** The token amounts the pool holds. */
  reserves: z.object({ base: measured(decimal), quote: measured(decimal) }),
  /** Whether the pool holds any liquidity at all. A pool with none has no depth and no price to trade at. */
  liquidity: z.enum(['active', 'none']),
  /** Why the pair is the way round it is. Decided once on the server and never flipped by a view (D48). */
  orientation: z.object({ reason: z.string().min(1).max(160) }),
  trust: z.object({ base: z.enum(TRUST_TIERS), quote: z.enum(TRUST_TIERS) }),
  /** The base token's security feed (DI-006), read when the pool is; unavailable where GoPlus has no answer. */
  security: measured(tokenSecuritySchema),
  /** The candle intervals this pool's chain and coverage offer. */
  intervals: z.array(z.enum(CANDLE_INTERVALS)).min(1).max(CANDLE_INTERVALS.length),
  /** Whether a deposit can be prepared, and why not when it cannot. */
  deposit: z.discriminatedUnion('allowed', [
    z.object({ allowed: z.literal(true) }),
    z.object({ allowed: z.literal(false), reason: z.string().min(1).max(200) }),
  ]),
  /**
   * The other pools of the base token on this chain, of any quote token and protocol, the deepest first (owner,
   * 2026-10-23: a dropdown of sibling pools in the workstation). Empty when the token trades in this pool only.
   */
  siblings: z.array(poolSummarySchema).max(SIBLING_LIMIT),
  asOf: unixSeconds,
});

const price = decimal;
/**
 * One candle. A bucket with trades has its prices; a bucket without trades, or one whose data is missing, has none, so
 * it is drawn as a gap and never as a flat candle (DESIGN.md 8). Prices are of the base token in the quote token.
 */
export const candleSchema = /* @__PURE__ */ z.discriminatedUnion('kind', [
  z.object({
    time: unixSeconds,
    kind: z.literal('traded'),
    coverage: z.enum(['complete', 'partial']),
    basis: z.enum(['swap', 'provider']),
    open: price,
    high: price,
    low: price,
    close: price,
    /** Volume of the bucket in US dollars, when it is known. */
    volumeUsd: decimal.nullable(),
  }),
  z.object({ time: unixSeconds, kind: z.literal('no_trades'), coverage: z.literal('complete') }),
  z.object({ time: unixSeconds, kind: z.literal('missing'), coverage: z.literal('missing') }),
]);

export const candleQuerySchema = /* @__PURE__ */ z.object({
  interval: z.enum(CANDLE_INTERVALS),
  /** Candles that open strictly before this time; the newest when it is left out. */
  before: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(CANDLE_LIMIT).default(500),
  /** The quote token by default; `usd` prices every bucket in US dollars (owner, 2026-10-23: the chart in USD). */
  unit: z.enum(CANDLE_UNITS).default('quote'),
});

export const candlePageSchema = /* @__PURE__ */ z.object({
  interval: z.enum(CANDLE_INTERVALS),
  /** What the prices are of, and in what: `quote` is `USD` for a page in US dollars. */
  subject: z.object({ base: z.string(), quote: z.string() }),
  unit: z.enum(CANDLE_UNITS),
  /** Oldest first. */
  items: z.array(candleSchema).max(CANDLE_LIMIT),
  /** The `before` of the page of older candles, or null when the pool's history starts here. */
  older: unixSeconds.nullable(),
  asOf: unixSeconds,
});

/** `GET /v1/pools/{pool}/depth`: the pool's liquidity in price bins around its price. */
export const depthSchema = /* @__PURE__ */ z.object({
  /** How the pool spreads its liquidity: initialized ticks, real bins, or none at all (v2-like pools). */
  grid: z.enum(['ticks', 'bins', 'none']),
  /** The pool price the bins were read at. */
  price: decimal,
  bins: z
    .array(
      z.object({
        low: decimal,
        high: decimal,
        /** The tokens the bin holds, and their value in US dollars. */
        base: decimal,
        quote: decimal,
        valueUsd: decimal,
      }),
    )
    .max(DEPTH_BIN_LIMIT),
  /** The bin the price is in, or null when the price is outside every bin or there are none. */
  active: z.number().int().nonnegative().nullable(),
  asOf: unixSeconds,
});

const dayValue = /* @__PURE__ */ z.object({ day: unixSeconds, value: decimal.nullable() });

/** `GET /v1/pools/{pool}/analytics`, read only when its panel opens. */
export const poolAnalyticsSchema = /* @__PURE__ */ z.object({
  windowDays: z.number().int().positive().max(90),
  feeAprPercent: measured(decimal),
  volumeToTvl: measured(decimal),
  /** One value a day, oldest first; a day with no value is null and drawn as a gap. */
  feesUsd: z.array(dayValue).max(90),
  volumeUsd: z.array(dayValue).max(90),
  asOf: unixSeconds,
});

/** The windows the trading of a pool is summed over, shortest first. */
export const STATS_WINDOWS = ['5m', '1h', '6h', '24h'] as const;
export type StatsWindow = (typeof STATS_WINDOWS)[number];
const count = /* @__PURE__ */ z.number().int().nonnegative();

/**
 * `GET /v1/pools/{pool}/stats`: how the pool traded in each window, and who provides its liquidity (owner,
 * 2026-10-15: the Overview, Token and Metrics tabs of the workstation, as on the `rebuild` branch). Every figure says
 * its own state: a window longer than the pool's life is unavailable, never a figure of the part that exists. Every
 * figure is one a reader of the chain derives from the pool's swap logs and its ticks or bins (owner, 2026-10-15: no
 * figure that is hard to get); counts of positions and of their owners are left out.
 */
export const poolStatsSchema = /* @__PURE__ */ z.object({
  windows: z
    .array(
      z.object({
        window: z.enum(STATS_WINDOWS),
        /** The change of the base token's price in US dollars over the window, in percent. */
        priceChangePercent: measured(decimal),
        /** The swaps of the window, and how many of them bought the base token. */
        swaps: measured(z.object({ total: count, buys: count })),
        volumeUsd: measured(decimal),
        /** What buys took out of the pool less what sells put in, in US dollars: positive when buyers led. */
        netFlowUsd: measured(decimal),
      }),
    )
    .length(STATS_WINDOWS.length),
  /** The spread of the hourly price over the last day, in percent: how far a range must reach to stay in. */
  volatilityPercent: measured(decimal),
  /** The liquidity within 2% of the price, which earns the fees of a swap now, in US dollars. */
  activeTvlUsd: measured(decimal),
  /** The distinct traders of the last day; unavailable where the chain does not say who swapped. */
  traders24h: measured(count),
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
  /** The share of the window the price spent inside the range. */
  inRangePercent: measured(decimal),
  /** The fees the range would have earned, as a yearly rate on its value. */
  feeAprPercent: measured(decimal),
  /** The range's value at the end against holding the two tokens, in percent. */
  versusHoldPercent: measured(decimal),
  asOf: unixSeconds,
});

export const swapSchema = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(96),
  time: unixSeconds,
  /**
   * What happened: `buy` takes base tokens out of the pool, `sell` puts them in; `add` and `remove` move liquidity in
   * or out (owner, 2026-10-22), `base` and `quote` then the two tokens moved, `trader` the provider.
   */
  side: z.enum(['buy', 'sell', 'add', 'remove']),
  price,
  base: decimal,
  quote: decimal,
  valueUsd: measured(decimal),
  /** Who swapped, shortened by the client; null when the chain does not say. */
  trader: z.string().max(64).nullable(),
  /** The transaction that made it: its hash, or its signature on Solana, for a link to the explorer. */
  txHash: z.string().min(1).max(128),
});

/**
 * How a deposit spreads over the bins of a bin pool (Meteora DLMM): evenly (`spot`), most at the price (`curve`), or
 * most at the two ends (`bid-ask`), or by the user's own shape, bin by bin (`custom`, owner 2026-10-22: the "Shape it"
 * of Meteora's DLMM Pro, sent as `weights`). A pool on ticks or with no grid takes none.
 */
export const ZAP_STRATEGIES = ['spot', 'curve', 'bid-ask', 'custom'] as const;
/**
 * What a deposit is paid with (the "Fund with" of the `rebuild` branch, owner 2026-10-15): the two tokens as typed
 * (`tokens`), or all of it from the chain's native coin or its stable coin, swapped into the two tokens.
 */
export const DEPOSIT_FUNDS = ['tokens', 'native', 'stable'] as const;
export const ZAP_SPEEDS = ['standard', 'fast', 'turbo'] as const;
/** The smallest and largest deposit, in US dollars (the zap amount setting allows the same). */
export const ZAP_LIMIT_USD = { min: 1, max: 1_000_000 } as const;
/**
 * How many bins a bin pool deposit spans before it is warned of (owner, 2026-10-22: no fixed limit; a range is as wide
 * as its prices, and a deposit over many bins is warned that it may not finish). Read from the Meteora DLMM program's
 * constants (`@meteora-ag/dlmm` 1.9.14, 2026-10-24): a position opens with 70 bins (`DEFAULT_BIN_PER_POSITION`), grows
 * by at most 91 bins a transaction (`MAX_RESIZE_LENGTH`), and holds at most 1400 (`POSITION_MAX_LENGTH`). So past
 * `caution` a deposit needs more transactions, any of which can fail; past `danger` (70 + 4 × 91) it needs five or
 * more; `most` is the widest a position can be. Other bin pools (PancakeSwap LBAMM, Ramses) are not yet read.
 */
export const BIN_WARNING = { caution: 70, danger: 434, most: 1400 } as const;

/**
 * `GET /v1/pools/{pool}/zap-quote`: what a deposit of `amountBase` and `amountQuote` would do, as the deposit of the
 * `rebuild` branch (owner, 2026-10-15). `range=full` is every price; `range=custom` needs `low` below `high`, and may
 * lie on one side of the price, where it holds one token only. A pool with no price grid takes only `full`; a bin pool
 * takes only `custom`, as it cannot hold every price, and at most `BIN_WARNING.most` bins. With `balance=on` a swap
 * fits what is paid to the split the range needs; with `off` the amounts must already fit it.
 */
export const zapQuoteQuerySchema = /* @__PURE__ */ z.object({
  amountBase: decimal.default('0'),
  amountQuote: decimal.default('0'),
  fund: z.enum(DEPOSIT_FUNDS).default('tokens'),
  balance: z.enum(['on', 'off']).default('on'),
  range: z.enum(['full', 'custom']),
  low: decimal.optional(),
  high: decimal.optional(),
  strategy: z.enum(ZAP_STRATEGIES).default('spot'),
  /**
   * The share of a bin pool deposit each bin of the range takes, from the lowest bin up, as whole numbers from 0 to 99
   * relative to one another (at most `BIN_WARNING.most` of them). Required by `strategy=custom`; with a preset it is
   * the preset's own shape, so the split of the two tokens the quote makes is the one the picker showed.
   */
  weights: z
    .string()
    .regex(/^\d{1,2}(,\d{1,2}){0,1399}$/)
    .optional(),
  /**
   * The most the price may move against the swap, in percent. `auto` is the default of the token's category
   * (ADR-0189: pegged 0.1, high and mid 0.5, low and micro 1, fresh 3), raised to the largest step the token made in
   * the last minute; a number is the user's own, never widened.
   */
  slippage: z.enum(['auto', '0.1', '0.5', '1']).or(decimal).default('auto'),
  speed: z.enum(ZAP_SPEEDS).default('standard'),
});

const tokenAmount = /* @__PURE__ */ z.object({ symbol: z.string().min(1).max(16), amount: decimal, valueUsd: decimal });

/**
 * DRAFT (owner, 2026-10-23): the swap sources Invictus asks at once and takes the best of
 * (`invictus-research/2026-10-swap-ranking`, `2026-10-swap-fee-sampling`): on EVM chains KyberSwap, the Uniswap API
 * (not on HyperEVM), 0x, LI.FI, Velora and Relay; on Solana Jupiter, LI.FI and Relay.
 */
export const SWAP_SOURCES = ['jupiter', 'kyberswap', 'uniswap', '0x', 'lifi', 'velora', 'relay'] as const;

/**
 * DRAFT (owner, 2026-10-23: the route is shown, not only counted): the route a swap takes and what the others offered.
 * `hops` are the pools it goes through, in order, each by its protocol and version and the two tokens, with its share
 * when the route splits; `compared` is every source asked, best first: what it would give of the bought token (null
 * when it had no route) and its own fee, which comes out of Invictus's all-in fee rather than on top.
 */
export const swapRouteSchema = /* @__PURE__ */ z.object({
  source: z.enum(SWAP_SOURCES),
  hops: z
    .array(
      z.object({
        protocol: z.string().min(1).max(32),
        variant: z.string().min(1).max(32),
        from: z.string().min(1).max(16),
        to: z.string().min(1).max(16),
        sharePercent: decimal,
      }),
    )
    .min(1)
    .max(8),
  compared: z
    .array(z.object({ source: z.enum(SWAP_SOURCES), receives: decimal.nullable(), feePercent: decimal }))
    .min(1)
    .max(10),
});

export const zapQuoteSchema = /* @__PURE__ */ z.object({
  /** What leaves the wallet: the two tokens as typed, or the native or stable coin that funds them. */
  pays: z.array(tokenAmount).min(1).max(2),
  /** What reaches the position, and its shape in words: "Full range", "Concentrated range", "Spot over 24 bins". */
  deposit: z.object({ base: tokenAmount, quote: tokenAmount, shape: z.string().min(1).max(80) }),
  /** The native coin is wrapped first, where the pool holds its wrapped form. */
  wrap: z.boolean(),
  /**
   * The swap that fits what is paid to the range, or null when none is needed: the best of `routes` was taken, what it
   * saved against the pool's own router, and the route itself with the others it was compared with (owner, 2026-10-23).
   */
  swap: z
    .object({
      from: tokenAmount,
      /** What the swap gives: one token, or both when the native or stable coin is in neither side of the pool. */
      to: z.array(tokenAmount).min(1).max(2),
      priceImpactPercent: decimal,
      routes: z.number().int().positive().max(10),
      savedUsd: decimal,
      route: swapRouteSchema,
    })
    .nullable(),
  /** The least of each token the deposit may receive at the slippage asked for; below it, the deposit stops. */
  minimum: z.object({ base: decimal, quote: decimal }),
  slippagePercent: decimal,
  /** Whether `slippagePercent` is the category's default (`auto`) rather than the user's own. */
  slippageAuto: z.boolean(),
  /** The category of the pool's token (ADR-0186), which set the default slippage. */
  category: z.enum(TOKEN_CATEGORIES),
  /** How many bins the deposit covers, on a bin pool; null elsewhere. */
  bins: z.number().int().positive().max(BIN_WARNING.most).nullable(),
  /**
   * What opening the position costs: the network and the platform fee (ADR-0186, ADR-0188). A zap's own swap pays no
   * swap fee. The platform fee is 0.10% of the position's value, at least $0.10 and with no maximum; a user who
   * attached a referrer's code pays 10% less for 90 days. It is taken from the zap's swap, or as a fee step when the
   * deposit swaps nothing.
   */
  fees: z.object({
    networkUsd: measured(decimal),
    /** How many transactions the deposit sends; each pays the network. */
    transactions: z.number().int().positive().max(8),
    platformFeePercent: decimal,
    /** The platform fee before the referral discount. */
    platformFeeUsd: decimal,
    /** What the referral discount takes off; `0` without one. */
    platformDiscountUsd: decimal,
    /** What is charged: the fee less its discount. */
    platformOpenUsd: decimal,
    /** When the referral discount ends; null without one. */
    discountEndsAt: unixSeconds.nullable(),
    takenBy: z.enum(['swap', 'fee-step']),
  }),
  /** What the user should know before sending, in words. */
  warnings: z.array(z.string().min(1).max(200)).max(5),
  /** The quote holds until this time; after it, a new one is asked for. */
  expiresAt: unixSeconds,
  asOf: unixSeconds,
});

/** What may stand on the quote side of a swap: the pool's quote token, or the chain's native or stable coin. */
export const SWAP_COUNTERS = ['quote', 'native', 'stable'] as const;

/**
 * `GET /v1/pools/{pool}/swap-quote`: what selling `amount` of one of the pool's two tokens for the other would give,
 * through the best route Invictus finds, for the Swap tab of the workstation (owner, 2026-10-15; a draft, `DESIGN`).
 */
export const swapQuoteQuerySchema = /* @__PURE__ */ z.object({
  /** The side of the pool that is sold; the other is bought. Not read when `pay` and `receive` are given. */
  sell: z.enum(['base', 'quote']).default('quote'),
  /**
   * DRAFT (owner, 2026-10-23): any two tokens of the chain's registry (`GET /v1/tokens`), each by its address, or
   * `native` for the chain's coin. When both are given they are the swap, routed through whatever pools the route
   * finds, and `sell` and `counter` are not read; `price` is then what one received token costs in the paid one.
   */
  pay: z.string().min(1).max(64).optional(),
  receive: z.string().min(1).max(64).optional(),
  /**
   * What stands on the quote side (owner, 2026-10-22): the pool's own quote token, or the chain's native or stable
   * coin, routed through it, so a base token is bought with, or sold for, the coin the wallet holds.
   */
  counter: z.enum(SWAP_COUNTERS).default('quote'),
  amount: decimal,
  /**
   * The most the price may move against the swap, in percent. `auto` is the default of the token's category
   * (ADR-0189: pegged 0.1, high and mid 0.5, low and micro 1, fresh 3), raised to the largest step the token made in
   * the last minute; a number is the user's own, never widened.
   */
  slippage: z.enum(['auto', '0.1', '0.5', '1']).or(decimal).default('auto'),
  speed: z.enum(ZAP_SPEEDS).default('standard'),
});

export const swapQuoteSchema = /* @__PURE__ */ z.object({
  pays: tokenAmount,
  receives: tokenAmount,
  /** The least of the bought token the swap may give at the slippage asked for; below it, the swap stops. */
  minimum: decimal,
  /** What one base token costs in the quote side's token at this swap, its price impact and fee included. */
  price: decimal,
  priceImpactPercent: decimal,
  /** The best of `routes` was taken; `savedUsd` is what it gave over the pool's own router. */
  routes: z.number().int().positive().max(10),
  savedUsd: decimal,
  route: swapRouteSchema,
  slippagePercent: decimal,
  /** Whether `slippagePercent` is the category's default (`auto`) rather than the user's own. */
  slippageAuto: z.boolean(),
  /** The category of the token that is not native or stable (ADR-0186): it sets the fee and the default slippage. */
  category: z.enum(TOKEN_CATEGORIES),
  /**
   * The swap fee, all in (ADR-0186): the category's rate at the user's volume tier, the provider's own fee netted out
   * of it, so the user pays the rate and nothing more. It is taken in the input token when that is native or stable,
   * otherwise in the output token (`swapFeeSymbol`).
   */
  fees: z.object({
    networkUsd: measured(decimal),
    swapFeePercent: decimal,
    swapFeeUsd: decimal,
    swapFeeSymbol: z.string().min(1).max(16),
  }),
  warnings: z.array(z.string().min(1).max(200)).max(5),
  expiresAt: unixSeconds,
  asOf: unixSeconds,
});

export type PoolDetail = z.infer<typeof poolDetailSchema>;
export type Candle = z.infer<typeof candleSchema>;
export type CandlePage = z.infer<typeof candlePageSchema>;
export type Depth = z.infer<typeof depthSchema>;
export type PoolAnalytics = z.infer<typeof poolAnalyticsSchema>;
export type PoolStats = z.infer<typeof poolStatsSchema>;
export type RangeEstimate = z.infer<typeof rangeEstimateSchema>;
export type Swap = z.infer<typeof swapSchema>;
export type PoolPathIdentity = z.infer<typeof poolPathSchema>;
export type ZapQuote = z.infer<typeof zapQuoteSchema>;
export type ZapQuoteQuery = z.infer<typeof zapQuoteQuerySchema>;
export type SwapQuote = z.infer<typeof swapQuoteSchema>;
export type SwapQuoteQuery = z.infer<typeof swapQuoteQuerySchema>;
export type SwapCounter = (typeof SWAP_COUNTERS)[number];
export type SwapRoute = z.infer<typeof swapRouteSchema>;
export type SwapSource = (typeof SWAP_SOURCES)[number];
export type TokenCategory = (typeof TOKEN_CATEGORIES)[number];
export type TokenSecurity = z.infer<typeof tokenSecuritySchema>;
export type SecurityCheck = (typeof SECURITY_CHECKS)[number];
export type ZapStrategy = (typeof ZAP_STRATEGIES)[number];
export type DepositFund = (typeof DEPOSIT_FUNDS)[number];
