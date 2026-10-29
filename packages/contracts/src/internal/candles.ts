// The candle row the indexer and the worker write (etl.md §1.2, ADR-0178): quote prices, both tokens in USD, and how
// much of the bucket has a USD price. The public `candleSchema` is a view of it.
import { z } from 'zod';
import { count, decimal, units, unixSeconds } from '../common.ts';
import { CANDLE_INTERVALS } from '../public/pool-detail.ts';

const ohlc = <T extends z.ZodType>(price: T) => z.strictObject({ open: price, high: price, low: price, close: price });

export const USD_COVERAGE = ['complete', 'partial', 'none'] as const;
export const usdCoverage = /* @__PURE__ */ z.enum(USD_COVERAGE);
export const CANDLE_BASES = ['swap', 'provider'] as const;
export const candleBasis = /* @__PURE__ */ z.enum(CANDLE_BASES);

export const candleRow = /* @__PURE__ */ z
  .strictObject({
    interval: z.enum(CANDLE_INTERVALS),
    time: unixSeconds,
    quote: ohlc(decimal),
    volume_token0: units,
    volume_token1: units,
    token0_usd: ohlc(decimal).nullable(),
    token1_usd: ohlc(decimal).nullable(),
    usd_coverage: usdCoverage,
    basis: candleBasis,
    trades: count,
  })
  .refine((row) => row.usd_coverage !== 'none' || (row.token0_usd === null && row.token1_usd === null), {
    message: 'a bucket without USD coverage carries no USD value',
    path: ['usd_coverage'],
  })
  .refine((row) => row.usd_coverage !== 'complete' || (row.token0_usd !== null && row.token1_usd !== null), {
    message: 'a bucket with complete USD coverage carries both USD values',
    path: ['usd_coverage'],
  });
export type CandleRow = z.infer<typeof candleRow>;

/** The buckets of one pool and interval a writer covers: `from` inclusive, `to` exclusive. Ranges never overlap. */
export const coverageRange = /* @__PURE__ */ z
  .strictObject({
    interval: z.enum(CANDLE_INTERVALS),
    from: unixSeconds,
    to: unixSeconds,
    basis: candleBasis,
  })
  .refine((range) => range.from < range.to, { message: 'an empty range', path: ['to'] });
export type CoverageRange = z.infer<typeof coverageRange>;
