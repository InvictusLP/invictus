// `GET /v1/pools/{pool}` and what hangs under it: candles, depth, analytics, stats, the range estimate and the zap quote
// (docs/web-api.md).
// `{pool}` is the five parts of the pool's link (WP-38 decides the real form). Every answer is checked against its
// shape before it leaves, so the mock cannot drift from the contract.
import type { TokenRef } from '@invictus/contracts';
import {
  CANDLE_LIMIT,
  candlePageSchema,
  candleQuerySchema,
  depthSchema,
  poolAnalyticsSchema,
  poolDetailSchema,
  poolPathSchema,
  poolStatsSchema,
  type RegistryToken,
  rangeEstimateQuerySchema,
  rangeEstimateSchema,
  swapQuoteQuerySchema,
  swapQuoteSchema,
  zapQuoteQuerySchema,
  zapQuoteSchema,
} from '@invictus/contracts';
import {
  candlesBefore,
  NO_TRAITS,
  type PoolTraits,
  poolAnalytics,
  poolDepth,
  poolDetail,
  quoteUsd,
  rangeEstimate,
  siblingsOf,
} from '../data/pool-market.ts';
import { poolStats } from '../data/pool-stats.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { swapQuote } from '../data/swap-quote.ts';
import { FUNDS, zapQuote } from '../data/zap-quote.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';
import { lookupToken, registryOf } from './tokens.ts';

const PART = '[^/]+';
const ROUTE = new RegExp(
  `^/v1/pools/(${PART})/(${PART})/(${PART})/(${PART})/(${PART})(?:/(candles|depth|analytics|stats|range-estimate|zap-quote|swap-quote))?$`,
);

/** What a scenario does to the pools of the workstation. */
export const traitsOf = (scenario: Scenario): PoolTraits =>
  scenario === 'pool-gaps'
    ? { gap: true, drained: false }
    : scenario === 'pool-drained'
      ? { gap: false, drained: true }
      : NO_TRAITS;

/** A registry token as every shape names it: without its tier and price. */
const refOnly = ({ tier: _tier, priceUsd: _price, ...ref }: RegistryToken): TokenRef => ref;

/**
 * The token a quote names by its symbol on the pool's chain: the pool's own two, else the registry's. A symbol the
 * registry does not hold is a fault of the mock, never a token made up.
 */
const tokensOn = (market: readonly PoolDefinition[], pool: PoolDefinition, now: number) => {
  const registry = registryOf(market, pool.identity.chain, now);
  const funds = FUNDS[pool.identity.chain];
  return (symbol: string): TokenRef => {
    if (symbol === pool.base.symbol) return pool.base;
    if (symbol === pool.quote.symbol) return pool.quote;
    const native = funds?.native === symbol || funds?.wrapped.includes(symbol);
    const found = registry.find((token) => (native ? token.address === null : token.symbol === symbol));
    if (!found) throw new Error(`The mock registry of ${pool.identity.chain} holds no ${symbol}.`);
    return refOnly(found);
  };
};

/** The pool a path names, or null when it names none of the market. */
export const findPool = (market: readonly PoolDefinition[], parts: readonly string[]) => {
  const parsed = poolPathSchema.safeParse(parts);
  if (!parsed.success) return null;
  const identity = parsed.data;
  const index = market.findIndex(
    (pool) =>
      pool.identity.chain === identity.chain &&
      pool.identity.protocol === identity.protocol &&
      pool.identity.variant === identity.variant &&
      pool.identity.deployment === identity.deployment &&
      pool.identity.poolKey.value.toLowerCase() === identity.poolKey.value.toLowerCase(),
  );
  const pool = market[index];
  return pool ? { pool, index } : null;
};

/** True when the path is one of the pool routes, so the server can send it here. */
export const isPoolRoute = (pathname: string) => ROUTE.test(pathname);

/** Answers one pool request. Pure: the same market, scenario, path, query and `now` give the same answer. */
export const poolRequest = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  pathname: string,
  params: URLSearchParams,
  now: number,
  startedAt: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The pool could not be read.');
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
  const match = ROUTE.exec(pathname);
  if (!match) return error(404, 'not_found', 'No such pool route.');
  const found = scenario === 'empty' ? null : findPool(market, match.slice(1, 6));
  if (!found) return error(404, 'not_found', 'The API does not know this pool.');
  const { pool, index } = found;
  const traits = traitsOf(scenario);
  const delay = scenario === 'slow' ? { delayMs: 2500 } : {};
  const query = Object.fromEntries(params);

  switch (match[6]) {
    case undefined:
      return {
        status: 200,
        body: poolDetailSchema.parse(poolDetail(pool, now, traits, index, siblingsOf(market, pool))),
        ...delay,
      };
    case 'candles': {
      const parsed = candleQuerySchema.safeParse(query);
      if (!parsed.success) return error(400, 'bad_request', `At most ${CANDLE_LIMIT} candles, of a known interval.`);
      const { interval, before, limit, unit } = parsed.data;
      const page = candlesBefore(pool, interval, before ?? now + 1, limit, now, traits, startedAt);
      // In US dollars: each price at the quote token's dollar price (a fixed one in the mock).
      const rate = unit === 'usd' ? Number(quoteUsd(pool)) : 1;
      const usd = (value: string) => {
        const next = Number(value) * rate;
        return next.toFixed(Math.min(20, Math.max(2, 14 - Math.floor(Math.log10(next)))));
      };
      const items =
        unit === 'usd'
          ? page.items.map((candle) =>
              candle.kind === 'traded'
                ? {
                    ...candle,
                    open: usd(candle.open),
                    high: usd(candle.high),
                    low: usd(candle.low),
                    close: usd(candle.close),
                  }
                : candle,
            )
          : page.items;
      const subject = { base: pool.base.symbol, quote: unit === 'usd' ? 'USD' : pool.quote.symbol };
      // The mock's quote tokens always have a dollar price, so a page in dollars is fully covered.
      const usdCoverage = unit === 'usd' ? ('complete' as const) : null;
      const body = { interval, subject, unit, usdCoverage, items, older: page.older, asOf: now };
      return { status: 200, body: candlePageSchema.parse(body), ...delay };
    }
    case 'depth':
      return { status: 200, body: depthSchema.parse(poolDepth(pool, now, traits)), ...delay };
    case 'analytics':
      return { status: 200, body: poolAnalyticsSchema.parse(poolAnalytics(pool, now)), ...delay };
    case 'stats':
      return { status: 200, body: poolStatsSchema.parse(poolStats(pool, now, traits)), ...delay };
    case 'zap-quote': {
      const parsed = zapQuoteQuerySchema.safeParse(query);
      if (!parsed.success)
        return error(400, 'bad_request', 'A deposit is two token amounts as decimals, with a known range.');
      const answer = zapQuote(pool, now, traits, parsed.data, tokensOn(market, pool, now));
      if ('problem' in answer) return error(answer.problem.status, answer.problem.code, answer.problem.message);
      return { status: 200, body: zapQuoteSchema.parse(answer.quote), ...delay };
    }
    case 'swap-quote': {
      const parsed = swapQuoteQuerySchema.safeParse(query);
      if (!parsed.success) return error(400, 'bad_request', 'A swap is a side to sell and an amount as a decimal.');
      const { pay, receive } = parsed.data;
      // Two tokens of the registry (a draft, owner 2026-10-23): each must be listed on the pool's chain.
      let pair: Parameters<typeof swapQuote>[5];
      if (pay !== undefined || receive !== undefined) {
        if (pay === undefined || receive === undefined)
          return error(400, 'bad_request', 'A swap of two tokens names both: pay and receive.');
        // A token off the registry is quoted too, marked unverified (owner, 2026-10-28).
        const [paid, received] = [pay, receive].map((ref) => lookupToken(market, pool.identity.chain, ref, now));
        if (!paid || !received) return error(400, 'bad_request', 'No token is at an address of the swap.');
        // A token without an exact price cannot be quoted: the mock refuses it, as the API would.
        if (paid.priceUsd.status !== 'exact' || received.priceUsd.status !== 'exact')
          return error(409, 'price_unavailable', 'A token of the swap has no price now.');
        pair = {
          pay: { ref: paid.token, usd: Number(paid.priceUsd.value), verified: paid.tier !== null },
          receive: { ref: received.token, usd: Number(received.priceUsd.value), verified: received.tier !== null },
        };
      }
      const answer = swapQuote(pool, now, traits, parsed.data, tokensOn(market, pool, now), pair);
      if ('problem' in answer) return error(answer.problem.status, answer.problem.code, answer.problem.message);
      return { status: 200, body: swapQuoteSchema.parse(answer.quote), ...delay };
    }
    default: {
      const parsed = rangeEstimateQuerySchema.safeParse(query);
      if (!parsed.success) return error(400, 'bad_request', 'A range is two prices and a lookback of 1 to 90 days.');
      const { low, high, lookbackDays } = parsed.data;
      return {
        status: 200,
        body: rangeEstimateSchema.parse(rangeEstimate(pool, now, low, high, lookbackDays)),
        ...delay,
      };
    }
  }
};
