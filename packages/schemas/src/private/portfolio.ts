// The open positions (`GET /v1/me/positions`) and the portfolio pages (`GET /v1/me/portfolio/*`). Every figure is a
// stored rollup read by key. A USD figure that can be unvalued is measured (C-3); token amounts are base units at the
// decimals of the pool's `base` and `quote` (C-2).
import * as z from '../builders.ts';
import {
  chainSlug,
  count,
  cursor,
  decimal,
  measured,
  percent,
  positionId,
  tokenRefSchema,
  units,
  unixSeconds,
  usd,
} from '../common.ts';
import { poolSummaryObject } from '../public/pools.ts';
import { ZAP_STRATEGIES } from '../public/quotes.ts';

export const PORTFOLIO_PERIODS = ['7d', '14d', '30d'] as const;
export const PORTFOLIO_GROUPS = ['token', 'pair', 'pool', 'position'] as const;
export const RANGE_STATES = ['in-range', 'near-edge', 'out-of-range'] as const;
export const POSITION_BAR_LIMIT = 160;

/** A day in UTC, `2026-10-14`. Days are UTC for every user. */
const day = /* @__PURE__ */ z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Open positions left out of a list and its totals because their stored data is missing or contradicts itself. */
const pending = /* @__PURE__ */ count.meta({
  description:
    "Open positions that can't be confirmed yet, each counted once: in no row beside this, whatever the page. While there is one, the totals and counts of open positions are unavailable.",
});
const month = /* @__PURE__ */ z.string().regex(/^\d{4}-\d{2}$/);
/** What identifies a pool on screen: enough for the pool cell and the link to its page. */
const pool = /* @__PURE__ */ poolSummaryObject.pick({
  identity: true,
  base: true,
  quote: true,
  feePercent: true,
  spacing: true,
});
/** Both tokens of a position, each in its base units. */
const pair = /* @__PURE__ */ z.object({ base: units, quote: units });

export const portfolioQuerySchema = /* @__PURE__ */ z.object({
  chain: chainSlug.optional().meta({ description: 'Only this chain; every chain when left out.' }),
  period: z.enum(PORTFOLIO_PERIODS).optional().meta({ description: 'The period results are over: 7, 14 or 30 days.' }),
  group: z
    .enum(PORTFOLIO_GROUPS)
    .optional()
    .meta({ description: 'How results are grouped: by token, pair, pool or position.' }),
  month: month.optional().meta({ description: 'The month of the calendar, as YYYY-MM in UTC.' }),
});
export const portfolioHistoryQuerySchema = /* @__PURE__ */ z.object({
  chain: chainSlug.optional().meta({ description: 'Only this chain; every chain when left out.' }),
  period: z.enum(PORTFOLIO_PERIODS).optional().meta({ description: 'The period results are over: 7, 14 or 30 days.' }),
  group: z
    .enum(PORTFOLIO_GROUPS)
    .optional()
    .meta({ description: 'How results are grouped: by token, pair, pool or position.' }),
  cursor: cursor.meta({ description: 'The cursor of the page to read.' }),
});
export const positionListQuerySchema = /* @__PURE__ */ z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .meta({ description: "How many positions per page; the server's default when left out, at most its maximum." }),
  cursor: cursor.optional().meta({ description: 'The nextCursor of the previous page.' }),
});
export const cursorQuerySchema = /* @__PURE__ */ z.object({ cursor: cursor.optional() });
export const positionPathSchema = /* @__PURE__ */ z.object({ id: positionId });

/** A count of open positions, null while one of them can't be confirmed. */
const openCount = /* @__PURE__ */ count
  .nullable()
  .meta({ description: "A count of open positions; null while one of them can't be confirmed." });
const bucket = /* @__PURE__ */ z.object({ positions: openCount, valueUsd: usd, percent: decimal.nullable() });
const slice = /* @__PURE__ */ z.object({
  key: z.string().min(1).max(160),
  label: z.string().min(1).max(64),
  valueUsd: usd,
  percent: decimal.nullable(),
});
/** One day and its figure, for a best or a worst day. Null when no day of the period has a result. */
const dayFigure = /* @__PURE__ */ z.object({ day, valueUsd: decimal }).nullable();

export const portfolioSummarySchema = /* @__PURE__ */ z
  .object({
    period: z.enum(PORTFOLIO_PERIODS),
    portfolioValueUsd: usd,
    portfolioChangePercent: percent,
    portfolioTodayUsd: usd,
    activeLiquidityUsd: usd,
    activeLiquidityChangePercent: percent,
    activeRanges: openCount,
    pending,
    /** What open and closed positions made, before gas, unclaimed fees included. */
    totalPnlUsd: usd.meta({ description: 'What open and closed positions made, before gas, unclaimed fees included.' }),
    totalReturnPercent: percent,
    realizedAllTimeUsd: usd,
    walletBalanceUsd: usd,
    wallets: count,
    realized: z.array(z.object({ day, valueUsd: usd })).max(31),
    realizedUsd: usd,
    profitDays: count,
    lossDays: count,
    bestDay: dayFigure,
    heat: z.array(z.object({ day, valueUsd: usd })).max(182),
    unclaimedFeesUsd: usd,
    unclaimed: z.object({ positions: openCount, largest: z.object({ pool, valueUsd: usd }).nullable() }),
    health: z.object({ inRange: bucket, nearEdge: bucket, outOfRange: bucket }),
    allocation: z.object({
      chain: z.array(slice).max(8),
      protocol: z.array(slice).max(8),
      token: z.array(slice).max(8),
    }),
    pools: z.array(z.object({ pool, netUsd: usd, feesUsd: usd, closed: count })).max(8),
    asOf: unixSeconds,
  })
  .meta({ description: 'The portfolio summary for a chain and period.' });

const subject = /* @__PURE__ */ z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('token'), token: tokenRefSchema }),
  z.object({
    kind: z.literal('pair'),
    base: tokenRefSchema,
    quote: tokenRefSchema,
    chains: z.array(chainSlug).min(1).max(8),
  }),
  z.object({ kind: z.literal('pool'), pool }),
  z.object({
    kind: z.literal('position'),
    id: positionId,
    pool,
    openedAt: unixSeconds,
    closedAt: unixSeconds,
    heldSeconds: count,
  }),
]);

const resultRow = /* @__PURE__ */ z.object({
  key: z.string().min(1).max(200),
  subject,
  capitalUsd: usd,
  exitUsd: usd,
  feesUsd: usd,
  /** Fees plus price effect, before gas. */
  realizedUsd: usd.meta({ description: 'Fees plus price effect, before gas.' }),
  gasUsd: usd,
  netUsd: usd,
  feesPercent: percent,
  netPercent: percent,
  closed: count,
  wins: count,
  /** An exit that could not be valued in full: the row's result is incomplete. */
  partial: z
    .boolean()
    .meta({ description: "An exit that could not be valued in full: the row's result is incomplete." }),
});

export const portfolioPerformanceSchema = /* @__PURE__ */ z
  .object({
    period: z.enum(PORTFOLIO_PERIODS),
    group: z.enum(PORTFOLIO_GROUPS),
    netPnlUsd: usd,
    roiPercent: percent,
    feesEarnedUsd: usd,
    totalVolumeUsd: usd,
    winRate: measured(z.object({ percent: decimal, wins: count, closed: count })),
    closedPositions: count,
    openedPositions: count,
    expectedValueUsd: usd,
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
    closes: z.array(z.object({ heldSeconds: count, capitalUsd: usd, netUsd: usd, netPercent: percent })).max(200),
    counts: z.object({ token: count, pair: count, pool: count, position: count }),
    rows: z.array(resultRow).max(25),
    nextCursor: cursor.nullable(),
    total: resultRow.pick({
      capitalUsd: true,
      feesUsd: true,
      realizedUsd: true,
      netUsd: true,
      closed: true,
      wins: true,
    }),
    asOf: unixSeconds,
  })
  .meta({ description: 'The results of a period: totals, results by day, and the best and worst day.' });

export const portfolioHistoryPageSchema = /* @__PURE__ */ z
  .object({
    rows: z.array(resultRow).max(25),
    nextCursor: cursor.nullable(),
    asOf: unixSeconds,
  })
  .meta({ description: 'A further page of closed results.' });

export const portfolioCalendarSchema = /* @__PURE__ */ z
  .object({
    month,
    today: day,
    days: z
      .array(
        z.object({
          day,
          result: measured(z.object({ realizedUsd: decimal, feesUsd: decimal, volumeUsd: decimal, closed: count })),
        }),
      )
      .max(31),
    totals: z.object({ realizedUsd: usd, feesUsd: usd, volumeUsd: usd, profitDays: count, lossDays: count }),
    closed: z.array(resultRow).max(200),
    firstMonth: month.nullable(),
    asOf: unixSeconds,
  })
  .meta({ description: 'Results by UTC day of one month.' });

/** `GET /v1/me/positions/{id}/replay`: the price of a closed position's pool around the time it was open. */
export const positionReplaySchema = /* @__PURE__ */ z
  .object({
    id: positionId,
    prices: z.array(decimal).min(2).max(96),
    lead: count,
    rangeLow: decimal,
    rangeHigh: decimal,
    candles: z
      .array(z.object({ at: unixSeconds, open: decimal, high: decimal, low: decimal, close: decimal }))
      .min(2)
      .max(96),
    /** The position's net result in USD at each candle's close; null only before it was opened, measured otherwise. */
    pnlUsd: z.array(usd.nullable()).min(2).max(96).meta({
      description:
        "The position's net result in USD at each candle's close; null only before it was opened, measured otherwise.",
    }),
    events: z.array(z.object({ candle: count, kind: z.enum(['add', 'claim']), usd: decimal })).max(32),
    asOf: unixSeconds,
  })
  .refine((replay) => replay.pnlUsd.length === replay.candles.length, {
    message: 'P&L samples must match the candle count',
    path: ['pnlUsd'],
  })
  .meta({
    description: "A closed position replayed: its pool's price around the time it was open, and its net result.",
  });

/** A position's liquidity over the pool's, for the Shape column; bars run from low price to high. */
const positionLiquidity = /* @__PURE__ */ z.object({
  grid: z.enum(['ticks', 'bins', 'none']),
  strategy: z.enum(ZAP_STRATEGIES).nullable(),
  bars: z.array(z.object({ low: decimal, high: decimal, poolUsd: usd, mine: decimal })).max(POSITION_BAR_LIMIT),
});

/** The open positions, largest deposit first. Prices and the range are of the base token in USD, on one scale. */
export const positionListSchema = /* @__PURE__ */ z
  .object({
    positions: z
      .array(
        z.object({
          id: positionId,
          pool,
          wallet: z.string().min(1).max(40),
          openedAt: unixSeconds,
          state: z.enum(RANGE_STATES),
          price: usd,
          /** Null for a position across every price, on a pool with no price grid. */
          rangeLow: usd
            .nullable()
            .meta({ description: 'Null for a position across every price, on a pool with no price grid.' }),
          rangeHigh: usd.nullable(),
          valueUsd: usd,
          changePercent: percent,
          depositUsd: usd,
          amounts: pair,
          unclaimedUsd: usd,
          /** What a claim would pay now, in base units of each token; unavailable until read. */
          unclaimed: measured(pair).meta({
            description: 'What a claim would pay now, in base units of each token; unavailable until read.',
          }),
          aprPercent: percent,
          liquidity: positionLiquidity,
        }),
      )
      .max(100),
    nextCursor: cursor.nullable().meta({ description: 'The cursor of the next page; null on the last.' }),
    pending,
    asOf: unixSeconds,
  })
  .meta({ description: "A page of the account's open positions, the largest deposit first." });

export type PortfolioSummary = z.infer<typeof portfolioSummarySchema>;
export type PortfolioPerformance = z.infer<typeof portfolioPerformanceSchema>;
export type PortfolioCalendar = z.infer<typeof portfolioCalendarSchema>;
export type PositionList = z.infer<typeof positionListSchema>;
export type PositionReplay = z.infer<typeof positionReplaySchema>;
export type AllocationSlice = PortfolioSummary['allocation']['chain'][number];
export type ResultRow = PortfolioPerformance['rows'][number];
export type PortfolioHistoryPage = z.infer<typeof portfolioHistoryPageSchema>;
export type OpenPosition = PositionList['positions'][number];
