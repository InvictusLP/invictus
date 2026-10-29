// `GET /v1/me/positions`: the open positions of the mock account, read from the same ledger as the portfolio pages,
// so a position's value and fees here are the ones the summary adds up.
import {
  type OpenPosition,
  POSITION_BAR_LIMIT,
  type PositionList,
  positionListSchema,
} from '@/internal/schemas/private';
import type { ZapStrategy } from '@/internal/schemas/public';
import { lastTrade, NO_TRAITS, poolDepth, quoteUsd as quoteUsdOf, usdPriceAt } from '../data/pool-market.ts';
import { decimal, type PoolDefinition } from '../data/pools.ts';
import { type LedgerPosition, WALLETS } from '../data/portfolio.ts';
import { toBaseUnits } from '../data/units.ts';
import type { MockResponse, Scenario } from './pools.ts';
import { ok, poolRef, prepare, stateOf } from './portfolio.ts';

const DAY = 86_400;
/** A price or an amount as decimal text: six significant digits, never in exponent form. */
const text = (value: number, places = 6) => {
  const fixed = value.toFixed(value >= 1 ? places : Math.min(14, places + Math.ceil(-Math.log10(value || 1))));
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
};

/**
 * What a concentrated position holds at a price, per unit of liquidity, from the formula of a tick range: the base
 * token `L(1/√P − 1/√Pb)` and the quote token `L(√P − √Pa)`, in dollars. Below the range it is all base, so its
 * value falls with the base token's price; above the range it is all quote, and its value stays where it was.
 */
const holdingAt = (price: number, low: number, high: number) => {
  const at = Math.min(Math.max(price, low), high);
  const base = 1 / Math.sqrt(at) - 1 / Math.sqrt(high);
  const quote = Math.sqrt(at) - Math.sqrt(low);
  return { base, quote, value: base * price + quote };
};

/** A tick pool's range is cut in this many even slices of log price. */
const RANGE_SLICES = 40;
const STRATEGIES: readonly ZapStrategy[] = ['spot', 'curve', 'bid-ask'];

/**
 * The position's liquidity on the pool's (DRAFT, owner 2026-10-23), on the US-dollar price of the range: bars of the
 * pool's own bins on a bin pool, of even slices of the range on a tick pool, over the range. A bar's pool value is the depth answer's, shared out by how much of each depth bin it covers in log
 * price; the position's own part is its shape: even on a tick pool, by its strategy on a bin pool (as `bookOf` shapes
 * the book's positions: Curve thins to its ends, Bid-ask grows to them).
 */
const liquidityOf = (
  pool: PoolDefinition,
  now: number,
  range: { low: number; high: number },
  strategy: ZapStrategy,
): OpenPosition['liquidity'] => {
  if (pool.spacing === null) return { grid: 'none', strategy: null, bars: [] };
  const bins = pool.spacing.kind === 'bin-step';
  const quoteUsd = Number(quoteUsdOf(pool));
  const depth = poolDepth(pool, now, NO_TRAITS);
  const book = depth.bins.map((bin) => ({
    low: Math.log(Number(bin.low) * quoteUsd),
    high: Math.log(Number(bin.high) * quoteUsd),
    value: bin.valueUsd.status === 'exact' ? Number(bin.valueUsd.value) : null,
  }));
  const [low, high] = [Math.log(range.low), Math.log(range.high)];
  // A bin pool's bars stand on its bin grid, which the depth answer's edges share; a tick pool's on the range's slices.
  const origin = bins ? Math.log(quoteUsd) : low;
  let width = bins ? Math.log(1 + pool.spacing.value / 10_000) : (high - low) / RANGE_SLICES;
  let first = Math.floor((low - origin) / width + 1e-9);
  let last = Math.ceil((high - origin) / width - 1e-9);
  if (last - first > POSITION_BAR_LIMIT) {
    width *= Math.ceil((last - first) / POSITION_BAR_LIMIT);
    first = Math.floor((low - origin) / width + 1e-9);
    last = Math.ceil((high - origin) / width - 1e-9);
  }
  const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));
  const centre = (low + high) / 2;
  const half = (high - low) / 2;
  const raw = Array.from({ length: last - first }, (_, index) => {
    const a = origin + (first + index) * width;
    const b = a + width;
    let poolUsd: number | null = 0;
    for (const bin of book) {
      const covered = overlap(a, b, bin.low, bin.high);
      if (covered === 0) continue;
      if (bin.value === null) {
        poolUsd = null;
        break;
      }
      poolUsd += (bin.value * covered) / (bin.high - bin.low);
    }
    const share = overlap(a, b, low, high) / width;
    const far = Math.min(1, Math.abs((a + b) / 2 - centre) / half);
    const shape = !bins || strategy === 'spot' ? 1 : strategy === 'curve' ? 1 - 0.8 * far : 0.2 + 0.8 * far;
    return { low: Math.exp(a), high: Math.exp(b), poolUsd, mine: share * shape };
  });
  const most = Math.max(...raw.map((bar) => bar.mine), 1e-12);
  return {
    grid: bins ? 'bins' : 'ticks',
    strategy: bins ? strategy : null,
    bars: raw.map((bar) => ({
      low: text(bar.low),
      high: text(bar.high),
      poolUsd:
        bar.poolUsd === null
          ? { status: 'unavailable', reason: 'The liquidity of the pool is not measured.' }
          : ok(bar.poolUsd.toFixed(2), now),
      mine: (bar.mine / most).toFixed(4),
    })),
  };
};

const openPosition = (position: LedgerPosition, now: number): OpenPosition => {
  const { pool, capital } = position;
  const opened = pool.basePrice;
  const quoteUsd = Number(quoteUsdOf(pool));
  // The range spans 6 to 22 percent of the price, and the price it was read at sits where the ledger says inside it.
  const width = (6 + Number(capital % 5n) * 4) / 100;
  const span = opened * width;
  const low = opened - (span * position.pricePosition) / 100;
  const high = low + span;
  const price = Number(usdPriceAt(pool, lastTrade(pool, now)));
  // A pool with no price grid holds liquidity across every price: it has no range, is never out of it, holds the two
  // tokens half and half by value, and its value moves with the square root of the price.
  const full = pool.spacing === null;
  const pricePosition = full ? 50 : ((price - low) / span) * 100;
  let moved = 0n;
  for (const day of position.days) moved += day.hold + day.divergence;
  // What the ledger says the position was worth at the price it was read at, carried to the price now.
  const before = Number(capital + moved) / 100;
  let dollars: number;
  let baseTokens: number;
  let quoteDollars: number;
  if (full) {
    dollars = before * Math.sqrt(price / opened);
    baseTokens = dollars / 2 / price;
    quoteDollars = dollars / 2;
  } else {
    const liquidity = before / holdingAt(opened, low, high).value;
    const held = holdingAt(price, low, high);
    dollars = liquidity * held.value;
    baseTokens = liquidity * held.base;
    quoteDollars = liquidity * held.quote;
  }
  const value = BigInt(Math.round(dollars * 100));
  moved = value - capital;
  const lastFees = position.days.at(-1)?.fees ?? 0n;
  // Fees accrue through the day at the rate of the last day, and only while the price is in the range.
  const accrued = pricePosition >= 0 && pricePosition <= 100 ? (lastFees * BigInt(now % DAY)) / BigInt(DAY) : 0n;
  const unclaimedCents = position.unclaimed + accrued;
  const unclaimed = Number(unclaimedCents) / 100;
  return {
    id: position.id,
    pool: poolRef(pool, now),
    wallet: WALLETS[Number(capital % BigInt(WALLETS.length))]?.name ?? 'Main',
    openedAt: position.opened * DAY,
    state: full ? 'in-range' : stateOf(pricePosition),
    price: ok(text(price), now),
    rangeLow: full ? null : ok(text(low), now),
    rangeHigh: full ? null : ok(text(high), now),
    valueUsd: ok(decimal(value, 2), now),
    changePercent: ok(decimal((moved * 10_000n) / capital, 2), now),
    depositUsd: ok(decimal(capital, 2), now),
    amounts: {
      base: toBaseUnits(baseTokens, pool.base.decimals),
      quote: toBaseUnits(quoteDollars / quoteUsd, pool.quote.decimals),
    },
    unclaimedUsd: ok(decimal(unclaimedCents, 2), now),
    unclaimed: ok(
      {
        base: toBaseUnits(unclaimed / 2 / price, pool.base.decimals),
        quote: toBaseUnits(unclaimed / 2 / quoteUsd, pool.quote.decimals),
      },
      now,
    ),
    aprPercent:
      value > 0n
        ? ok(decimal((lastFees * 365n * 10_000n) / value, 2), now)
        : { status: 'unavailable', reason: 'The position holds nothing to earn on.' },
    liquidity: liquidityOf(pool, now, { low, high }, STRATEGIES[Number(capital % 3n)] ?? 'spot'),
  };
};

export const positionList = (ledger: readonly LedgerPosition[], scenario: Scenario, now: number): MockResponse => {
  const ready = prepare(ledger, scenario, 'The positions');
  if ('failed' in ready) return ready.failed;
  const positions = ready.ledger
    .filter((position) => position.closed === null)
    .map((position) => openPosition(position, now))
    // Largest deposit first, an order the live price does not change, so rows never jump while they are read.
    .sort((a, b) => Number(b.depositUsd) - Number(a.depositUsd));
  const body: PositionList = { positions, asOf: now };
  return { status: 200, body: positionListSchema.parse(body), delayMs: ready.delayMs };
};
