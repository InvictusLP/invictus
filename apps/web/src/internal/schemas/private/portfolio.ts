// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. The portfolio pages of `GET /v1/me/portfolio/*` and `GET /v1/me/wallets`, as the web prototype needs them
// (WP-98). The brief that owns the real shapes (WP-92) replaces this file; nothing outside the web app and its mock
// API may rely on it until then. Every figure is one the API has stored (docs/positions.md, Rollups): a request reads
// rows by key and computes nothing over history.
import { z } from 'zod';
import { decimal, measured, poolSummaryObject, unixSeconds, ZAP_STRATEGIES } from '../public/index.ts';

export const PORTFOLIO_PERIODS = ['7d', '14d', '30d'] as const;
export const PORTFOLIO_GROUPS = ['token', 'pair', 'pool', 'position'] as const;
export const RANGE_STATES = ['in-range', 'near-edge', 'out-of-range'] as const;

const usd = /* @__PURE__ */ measured(decimal);
const percent = /* @__PURE__ */ measured(decimal);
const count = /* @__PURE__ */ z.number().int().nonnegative();
/** Names the page after the one given. The API's own text: the web sends it back and never reads it. */
const cursor = /* @__PURE__ */ z.string().min(1).max(64);
/** A day in UTC, `2026-10-14`. Days are UTC for every user. */
const day = /* @__PURE__ */ z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const token = /* @__PURE__ */ poolSummaryObject.shape.base;
/** What identifies a pool on screen: enough for the pool cell and for the link to its page. */
const pool = /* @__PURE__ */ poolSummaryObject.pick({
  identity: true,
  base: true,
  quote: true,
  feePercent: true,
  spacing: true,
});

const bucket = /* @__PURE__ */ z.object({ positions: count, valueUsd: decimal, percent: decimal });
/** One part of the liquidity: a chain, a protocol or a token, with its value and its share in percent. */
const slice = /* @__PURE__ */ z.object({
  key: z.string().min(1).max(160),
  label: z.string().min(1).max(64),
  valueUsd: decimal,
  percent: decimal,
});
/** One day and a figure of it, for a best or a worst day. Null when no day of the period has a result. */
const dayFigure = /* @__PURE__ */ z.object({ day, valueUsd: decimal }).nullable();

export const portfolioSummarySchema = /* @__PURE__ */ z.object({
  period: z.enum(PORTFOLIO_PERIODS),
  /** Liquidity, unclaimed fees and wallet balances together, with what the day so far changed. */
  portfolioValueUsd: usd,
  portfolioChangePercent: percent,
  portfolioTodayUsd: usd,
  activeLiquidityUsd: usd,
  activeLiquidityChangePercent: percent,
  activeRanges: count,
  /** Fees, price effect and gas of every position since the first deposit, and that over the deposits. */
  totalPnlUsd: usd,
  totalReturnPercent: percent,
  /** The part of it that closed positions have locked in. */
  realizedAllTimeUsd: usd,
  walletBalanceUsd: usd,
  wallets: count,
  /** The result of the positions closed on each day of the period, oldest first. A day not valued is a gap. */
  realized: z.array(z.object({ day, valueUsd: usd })).max(31),
  realizedUsd: usd,
  profitDays: count,
  lossDays: count,
  bestDay: dayFigure,
  /**
   * The realized result of each of the last 26 weeks of days, oldest first, whatever the period: the rhythm of the
   * account, drawn as a heatmap. A day before the account's first position is not in it.
   */
  heat: z.array(z.object({ day, valueUsd: usd })).max(182),
  unclaimedFeesUsd: usd,
  unclaimed: z.object({ positions: count, largest: z.object({ pool, valueUsd: decimal }).nullable() }),
  health: z.object({ inRange: bucket, nearEdge: bucket, outOfRange: bucket }),
  /** Where the open liquidity is, three ways. The parts of each add up to the liquidity. */
  allocation: z.object({ chain: z.array(slice).max(8), protocol: z.array(slice).max(8), token: z.array(slice).max(8) }),
  /** The pools the result of the period came from, largest result first, either way. */
  pools: z.array(z.object({ pool, netUsd: decimal, feesUsd: decimal, closed: count })).max(8),
  asOf: unixSeconds,
});
export type PortfolioSummary = z.infer<typeof portfolioSummarySchema>;
export type AllocationSlice = z.infer<typeof slice>;

const subject = /* @__PURE__ */ z.discriminatedUnion('kind', [
  /** A token is of one chain. A pair is the same two symbols, on every chain the account held them on. */
  z.object({ kind: z.literal('token'), token, chain: z.string().min(1).max(64) }),
  z.object({
    kind: z.literal('pair'),
    base: token,
    quote: token,
    chains: z.array(z.string().min(1).max(64)).min(1).max(8),
  }),
  z.object({ kind: z.literal('pool'), pool }),
  z.object({
    kind: z.literal('position'),
    id: z.string().min(1).max(64),
    pool,
    openedAt: unixSeconds,
    closedAt: unixSeconds,
    heldSeconds: count,
  }),
]);

const resultRow = /* @__PURE__ */ z.object({
  key: z.string().min(1).max(160),
  subject,
  /** What was deposited, and what it was worth when it was taken out. */
  capitalUsd: decimal,
  exitUsd: decimal,
  feesUsd: decimal,
  /** Fees plus price effect, before gas. */
  realizedUsd: decimal,
  gasUsd: decimal,
  netUsd: decimal,
  /** The fees and the net result over the deposit, in percent. */
  feesPercent: decimal,
  netPercent: decimal,
  closed: count,
  wins: count,
  /** An exit that could not be valued in full: the row's result is incomplete. */
  partial: z.boolean(),
});

export const portfolioPerformanceSchema = /* @__PURE__ */ z.object({
  period: z.enum(PORTFOLIO_PERIODS),
  group: z.enum(PORTFOLIO_GROUPS),
  /** The result of the positions closed in the period, and that over their deposits. */
  netPnlUsd: usd,
  roiPercent: percent,
  feesEarnedUsd: usd,
  /** The deposits of every position the account ever opened. */
  totalVolumeUsd: usd,
  winRate: measured(z.object({ percent: decimal, wins: count, closed: count })),
  closedPositions: count,
  openedPositions: count,
  /** The net result for each closed position, on average. */
  expectedValueUsd: usd,
  /**
   * The realized result of each day and the sum up to it, oldest first, with the day split in two: what the
   * positions closed with a gain made together, and what those closed with a loss lost together (zero or below).
   * The two add up to the day's result. A day not valued is a gap.
   */
  days: z
    .array(
      z.object({
        day,
        result: measured(
          z.object({
            realizedUsd: decimal,
            profitUsd: decimal,
            lossUsd: decimal,
            cumulativeUsd: decimal,
            closed: count,
          }),
        ),
      }),
    )
    .max(31),
  bestDay: dayFigure,
  worstDay: dayFigure,
  /**
   * Every position closed in the period by itself, newest first: how long it was held, what was deposited, and
   * its result. It is what a view draws each position from, whatever the history is grouped by.
   */
  closes: z.array(z.object({ heldSeconds: count, capitalUsd: decimal, netUsd: decimal, netPercent: decimal })).max(200),
  /** How many rows each grouping has. */
  counts: z.object({ token: count, pair: count, pool: count, position: count }),
  /**
   * The first page of the positions closed in the period, grouped; the rest by `nextCursor` from
   * `GET /v1/me/portfolio/history`. Every grouping has the same total.
   */
  rows: z.array(resultRow).max(25),
  nextCursor: cursor.nullable(),
  total: resultRow.pick({ capitalUsd: true, feesUsd: true, realizedUsd: true, netUsd: true, closed: true, wins: true }),
  asOf: unixSeconds,
});
export type PortfolioPerformance = z.infer<typeof portfolioPerformanceSchema>;

/**
 * `GET /v1/me/portfolio/history?period=&group=&chain=&cursor=`: the page of the history after the one the cursor came
 * with, in the order of the performance's first page. A history of many positions is read a page at a time.
 */
export const portfolioHistoryPageSchema = /* @__PURE__ */ z.object({
  rows: z.array(resultRow).max(25),
  nextCursor: cursor.nullable(),
  asOf: unixSeconds,
});
export type PortfolioHistoryPage = z.infer<typeof portfolioHistoryPageSchema>;
export type ResultRow = z.infer<typeof resultRow>;

/**
 * `GET /v1/me/positions/:id/replay`: the price of a closed position's pool around the time it was open, oldest first,
 * as a part of the price it was opened at. The first `lead` points are from just before it was opened, so a replay
 * can show it being opened. The range the position was opened with is on the same scale. It is asked for only when
 * a position's share card is opened, so the history list does not carry a price series for every row.
 */
export const positionReplaySchema = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  prices: z.array(decimal).min(2).max(96),
  lead: count,
  rangeLow: decimal,
  rangeHigh: decimal,
  /**
   * DRAFT (owner, 2026-10-24: the replay as candles): the same stretch as `prices`, one candle a point, each with its
   * time and its open, high, low and close, on the scale of `prices`. `lead` is the candle the position opened in.
   */
  candles: z
    .array(z.object({ at: unixSeconds, open: decimal, high: decimal, low: decimal, close: decimal }))
    .min(2)
    .max(96),
  /** DRAFT: the position's net result in US dollars at the close of each candle; null before it was opened. */
  pnlUsd: z.array(decimal.nullable()).min(2).max(96),
  /**
   * DRAFT (owner, 2026-10-24: coins burst where the user acted): what the user did to the position while it was open,
   * each at the candle it happened in: liquidity added, or fees claimed, and its amount in US dollars.
   */
  events: z.array(z.object({ candle: count, kind: z.enum(['add', 'claim']), usd: decimal })).max(32),
  asOf: unixSeconds,
});
export type PositionReplay = z.infer<typeof positionReplaySchema>;

/** Both tokens of a position, each in its own units. */
const pair = /* @__PURE__ */ z.object({ base: decimal, quote: decimal });

/** The most bars a position's liquidity is drawn in; past it, neighbouring bins or slices share a bar. */
export const POSITION_BAR_LIMIT = 160;

/**
 * DRAFT (owner, 2026-10-23): a position's liquidity on the pool's, for the Shape column of the positions list, so the
 * list draws the user's shape over the pool's depth without a depth read for every row. The bars run from low price to
 * high over the range, on the same US-dollar price as the range: a bin pool's own
 * bins, a tick pool's range cut in even slices of log price. `poolUsd` is what the whole pool holds in the bar; `mine`
 * is the position's own liquidity there, from 0 to 1 of its fullest bar. A pool with no price grid has no bars.
 * `strategy` is how a bin pool position was spread over its bins; null on a tick pool, which holds the same liquidity
 * at every price of its range, and on a pool with no grid.
 */
const positionLiquidity = /* @__PURE__ */ z.object({
  grid: z.enum(['ticks', 'bins', 'none']),
  strategy: z.enum(ZAP_STRATEGIES).nullable(),
  bars: z.array(z.object({ low: decimal, high: decimal, poolUsd: decimal, mine: decimal })).max(POSITION_BAR_LIMIT),
});

/**
 * `GET /v1/me/positions`: the open positions of the account, largest deposit first, an order a moving price does
 * not change. Prices and the range are the price of the base token in US dollars, on one scale, so the range
 * bar is drawn from them as they are.
 */
export const positionListSchema = /* @__PURE__ */ z.object({
  positions: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        pool,
        /** The name of the wallet that holds it. */
        wallet: z.string().min(1).max(40),
        openedAt: unixSeconds,
        state: z.enum(RANGE_STATES),
        price: decimal,
        /**
         * The edges of the range. Null for a position across every price: a pool with no price grid (`spacing`
         * null: v2, CPMM), whose liquidity is always earning. A tick pool or a bin pool always has both.
         */
        rangeLow: decimal.nullable(),
        rangeHigh: decimal.nullable(),
        /** What it is worth now, and that against what was deposited, in percent. */
        valueUsd: usd,
        changePercent: percent,
        depositUsd: decimal,
        amounts: pair,
        /** The fees earned and not yet claimed, in dollars and in each token. */
        unclaimedUsd: decimal,
        unclaimed: pair,
        /** The fees of the last day over the value, for a year. */
        aprPercent: percent,
        liquidity: positionLiquidity,
      }),
    )
    .max(100),
  asOf: unixSeconds,
});
export type PositionList = z.infer<typeof positionListSchema>;
export type OpenPosition = PositionList['positions'][number];

export const portfolioCalendarSchema = /* @__PURE__ */ z.object({
  /** The month, `2026-10`, and the day the answer was made on. */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  today: day,
  /** Every day of the month up to today, oldest first, with the result of the positions closed on it. */
  days: z
    .array(
      z.object({
        day,
        result: measured(z.object({ realizedUsd: decimal, feesUsd: decimal, volumeUsd: decimal, closed: count })),
      }),
    )
    .max(31),
  totals: z.object({
    realizedUsd: decimal,
    feesUsd: decimal,
    volumeUsd: decimal,
    profitDays: count,
    lossDays: count,
  }),
  /** The positions closed in the month, newest first: a day's own list is read from it. */
  closed: z.array(resultRow).max(200),
  /** The first month that has a result, so the calendar does not step before it. Null with no history. */
  firstMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .nullable(),
  asOf: unixSeconds,
});
export type PortfolioCalendar = z.infer<typeof portfolioCalendarSchema>;

const holding = /* @__PURE__ */ z.object({
  token,
  /** The chain the balance is on, in CAIP-2 format. */
  chain: z.string().min(1).max(64),
  /** The token's decimals on this chain, so an amount is never written to more places than it has. */
  decimals: z.number().int().min(0).max(36),
  /**
   * Of a stable coin or a wrapped asset: `canonical`, issued on this chain by its issuer (Circle's USDC on Base), or
   * `bridged`, a bridge's token standing for it (USDbC). Two such tokens are never added up as one. Null for others.
   */
  issuance: z.enum(['canonical', 'bridged']).nullable(),
  /**
   * Why the holding is listed (owner, 2026-10-24): `registry`, a token of the Invictus token list (`GET /v1/tokens`),
   * or `discovered`, a token found in the wallet's balance on chain that is not on the list yet (a new token), shown
   * because it has a price and passed the honeypot check.
   */
  listing: z.enum(['registry', 'discovered']),
  /** What the wallet holds on the chain, in token units. Its worth is `valueUsd`. */
  amount: decimal,
  /** The part of `amount` held for an operation in flight: in the wallet, not spendable until it ends. */
  reserved: decimal,
  /** `amount` less `reserved`: what an action may spend. Given by the API, never worked out in the browser. */
  available: decimal,
  /** On its way to this wallet by a bridge: not in `amount`, not in `valueUsd`, not spendable, counted nowhere else. */
  inTransit: decimal,
  priceUsd: usd,
  valueUsd: usd,
  /** The holding's part of its wallet, in percent. */
  percent: decimal,
});

/**
 * The wallets of the account and what each holds, read from the wallet's balances on chain (owner, 2026-10-24): every
 * token of the token list it holds, and every other token it holds that has a price and is not a honeypot. A token
 * with no price or no worth (dust, an airdrop of spam) and a honeypot are left out, so a holding is always worth
 * something and can be sold.
 */
export const walletListSchema = /* @__PURE__ */ z.object({
  /** Every wallet together. */
  totalUsd: usd,
  wallets: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().min(1).max(40),
        /** `embedded` is a wallet the wallet vendor made for the account; `linked` is the user's own, connected. */
        kind: z.enum(['embedded', 'linked']),
        family: z.enum(['evm', 'solana']),
        address: z.string().min(1).max(64),
        valueUsd: usd,
        /** The wallet's part of every wallet together, in percent. */
        percent: decimal,
        holdings: z.array(holding).max(100),
      }),
    )
    .max(20),
  asOf: unixSeconds,
});
export type WalletList = z.infer<typeof walletListSchema>;
