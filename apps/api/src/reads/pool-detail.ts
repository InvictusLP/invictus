import { createRatio, formatRatio, type Ratio } from '@invictus/core';
import { reservePrice, sqrtPriceToPrice } from '@invictus/protocols';
import {
  CANDLE_INTERVAL_SECONDS,
  CANDLE_INTERVALS,
  type Measured,
  POOL_ACTIONS,
  type PoolDetail,
  type PoolSummary,
  SECURITY_SOURCES,
} from '@invictus/schemas';
import { storedInterval } from './candles.ts';
import { type Freshness, figure, missing, priceFigure } from './figure.ts';
import { type CardRow, poolSummary } from './pool-card.ts';
import { type LockedLiquidity, type RiskRow, securityFigure } from './token-page.ts';

type Maybe<T> = T | null;
type Source = (typeof SECURITY_SOURCES)[number];

/** The card of one pool and what the detail adds to it, as the stored tables give it. */
export type DetailRow = CardRow & {
  liquidity: 'active' | 'none';
  /** The pool's price base is token0; else token1. */
  base_is_token0: boolean;
  sqrt_price: Maybe<string>;
  /** `stable` for a constant-product pool on the stable curve, whose price is not its reserves' ratio. */
  curve: Maybe<string>;
  reserve0: Maybe<string>;
  reserve1: Maybe<string>;
  state_at: Maybe<string>;
  orientation_reason: string;
  orientation_confidence: string;
  base_trust: PoolDetail['trust']['base'];
  quote_trust: PoolDetail['trust']['quote'];
  quote_price: Maybe<string>;
  quote_price_state: Maybe<string>;
  quote_price_reason: Maybe<string>;
  quote_price_at: Maybe<string>;
  base_total_supply: Maybe<string>;
  base_circulating_supply: Maybe<string>;
  supply_at: Maybe<string>;
  supply_until: Maybe<string>;
  locked_source: Maybe<string>;
  locked_pct: Maybe<string>;
  locked_at: Maybe<string>;
  /** The base token's rows of `asset.risks`. */
  risks: RiskRow[];
};

export type DetailInput = {
  row: DetailRow;
  /** Pools of the base token on this chain, deepest first, as list rows. */
  siblings: readonly CardRow[];
  /** `execution.action_flags` of the pool's deployment: action to enabled. */
  flags: ReadonlyMap<string, boolean>;
  /** The resolutions the pool has candle coverage rows for. */
  covered: ReadonlySet<string>;
};

export type DetailSettings = { fresh: Freshness; securityStaleAfter: number; places: number };

const inverse = (price: Ratio): Ratio => createRatio(price.denominator, price.numerator);
const sources: readonly string[] = SECURITY_SOURCES;

/**
 * One base token in the quote token from the stored state: a tick pool from its square-root price, a reserve pool from
 * its reserves. Any other family, a pool without its state, or one with an empty side has no price here.
 */
function poolPrice(row: DetailRow, { fresh, places }: DetailSettings): PoolDetail['poolPrice'] {
  const { base_decimals: decimalsBase, quote_decimals: decimalsQuote } = row;
  if (decimalsBase === null || decimalsQuote === null || row.state_at === null)
    return missing('the pool state or a token decimals is not stored yet');
  const [decimals0, decimals1] = row.base_is_token0 ? [decimalsBase, decimalsQuote] : [decimalsQuote, decimalsBase];
  if (row.curve === 'stable')
    return missing("a stable-curve pool's price is not its reserves' ratio, and is not read yet");
  let price01: Ratio | undefined;
  if (row.family === 'tick' && row.sqrt_price !== null && BigInt(row.sqrt_price) > 0n)
    price01 = sqrtPriceToPrice(BigInt(row.sqrt_price), decimals0, decimals1);
  else if (row.family === 'reserve' && row.reserve0 !== null && row.reserve1 !== null)
    if (BigInt(row.reserve0) > 0n && BigInt(row.reserve1) > 0n)
      price01 = reservePrice(BigInt(row.reserve0), BigInt(row.reserve1), decimals0, decimals1);
  if (!price01) return missing('this pool has no price from its state yet');
  return figure(
    formatRatio(row.base_is_token0 ? price01 : inverse(price01), places, 'toward-zero'),
    row.state_at,
    '',
    fresh,
  );
}

/**
 * An amount from the supply sample. Supply is sampled on its own slow schedule, so its sample says how long it holds, as
 * it does for the FDV.
 */
function supply(value: Maybe<string>, row: DetailRow, reason: string, now: number): Measured<string> {
  if (value === null || row.supply_at === null) return missing(reason);
  const status = Number(row.supply_until ?? 0) > now ? 'exact' : 'stale';
  return { status, value, observedAt: Number(row.supply_at) };
}

/** The intervals the pool's coverage offers; seconds come from the minute coverage and only on a tick pool. */
function intervals(row: DetailRow, covered: ReadonlySet<string>): PoolDetail['intervals'] {
  const offered = CANDLE_INTERVALS.filter((interval) => {
    if (CANDLE_INTERVAL_SECONDS[interval] < 60) return row.family === 'tick' && covered.has('1m');
    return covered.has(storedInterval(interval));
  });
  // A pool nothing is covered for yet still answers every interval, each bucket a gap, never an invented price.
  return offered.length > 0 ? offered : [...CANDLE_INTERVALS];
}

/** An action is offered when its flag for the deployment is on; any other state refuses it, with the reason. */
function actions(flags: ReadonlyMap<string, boolean>): PoolDetail['actions'] {
  return Object.fromEntries(
    POOL_ACTIONS.map((action) => {
      const flag = flags.get(action);
      return [
        action,
        flag === true
          ? { enabled: true }
          : {
              enabled: false,
              reason: flag === false ? 'turned off for this deployment' : 'not turned on for this deployment yet',
            },
      ];
    }),
  ) as PoolDetail['actions'];
}

const locked = (row: DetailRow): Maybe<LockedLiquidity> =>
  row.locked_source !== null && row.locked_pct !== null && row.locked_at !== null && sources.includes(row.locked_source)
    ? { source: row.locked_source as Source, percent: row.locked_pct, at: Number(row.locked_at) }
    : null;

/**
 * The pool page from its stored rows. Every figure is as old as its row and `unavailable` with a reason when it is
 * missing; the circulating supply stays unavailable until the token's exclusions were reviewed, as the card's figures
 * do. A pool whose tokens lack a symbol, a name or decimals has no valid page (undefined).
 */
export function poolDetail(input: DetailInput, settings: DetailSettings): PoolDetail | undefined {
  const { row, siblings, flags, covered } = input;
  const { fresh } = settings;
  const pool = poolSummary(row, fresh);
  if (!pool) return undefined;
  const reviewed = pool.sources.supply.exclusions !== null;
  const [baseReserve, quoteReserve] = row.base_is_token0 ? [row.reserve0, row.reserve1] : [row.reserve1, row.reserve0];
  return {
    pool,
    poolPrice: poolPrice(row, settings),
    quotePriceUsd: priceFigure(
      { price: row.quote_price, state: row.quote_price_state, reason: row.quote_price_reason, at: row.quote_price_at },
      fresh,
    ),
    reserves: {
      base: figure(baseReserve, row.state_at, 'the pool state is not stored yet', fresh),
      quote: figure(quoteReserve, row.state_at, 'the pool state is not stored yet', fresh),
    },
    supply: {
      total: supply(row.base_total_supply, row, 'the supply is not read yet', fresh.now),
      circulating:
        reviewed && row.base_circulating_supply !== null
          ? supply(row.base_circulating_supply, row, '', fresh.now)
          : missing('circulating supply is not reviewed yet'),
    },
    liquidity: row.liquidity,
    orientation: { reason: `${row.orientation_reason.replaceAll('_', ' ')}, ${row.orientation_confidence} confidence` },
    trust: { base: row.base_trust, quote: row.quote_trust },
    security: securityFigure(row.risks, locked(row), { now: fresh.now, staleAfter: settings.securityStaleAfter }),
    intervals: intervals(row, covered),
    actions: actions(flags),
    siblings: siblings.flatMap((card) => {
      const summary: PoolSummary | undefined = poolSummary(card, fresh);
      return summary ? [summary] : [];
    }),
    sources: pool.sources.figures,
    asOf: Number(row.as_of),
  };
}
