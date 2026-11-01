// One pool of the mock market as the workstation reads it: its price in the quote token, candles, depth, swaps and the
// live state, each a pure function of the pool and the time. A pool trades only at its own trade times,
// so a quiet pool has buckets with no trades, and a busy one many swaps a minute. Every amount leaves as an exact
// decimal string; floating-point numbers are used only inside the generator, as in `pools.ts`.
import type {
  Candle,
  CandleInterval,
  Depth,
  LiveDelta,
  LiveSnapshot,
  PoolAnalytics,
  PoolDetail,
  RangeEstimate,
  Swap,
  TokenSecurity,
} from '@invictus/contracts';
import { CANDLE_INTERVAL_SECONDS, CANDLE_INTERVALS, SIBLING_LIMIT, SWAP_LIMIT } from '@invictus/contracts';
import { type PoolDefinition, priceUnitsAt, snapshot } from './pools.ts';
import { createRandom } from './random.ts';
import { toBaseUnits } from './units.ts';

/** How a scenario changes one pool: data missing for a stretch of time, or every bit of liquidity withdrawn. */
export type PoolTraits = { gap: boolean; drained: boolean };
export const NO_TRAITS: PoolTraits = { gap: false, drained: false };

const USD_PLACES = 10;
/** A pool price has more places than a US dollar price: a cheap token in WETH is a small number. */
const POOL_PLACES = 14;
/** The quote tokens' price in US dollars, a fixed figure of the mock market. */
const QUOTE_USD_CENTS: Record<string, bigint> = { WETH: 412655n, SOL: 18420n, WBNB: 71230n, WHYPE: 4871n };
/** The most trades a bucket is sampled at, so a long bucket of a busy pool stays cheap to build. */
const SAMPLES = 128;
/** The stretch the `pool-gaps` scenario has no data for: from 3 hours to 2 hours 20 minutes before the start. */
const GAP = { from: 3 * 3600, to: 2 * 3600 + 20 * 60 };

const trim = (text: string) => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
const write = (units: bigint, places: number) => {
  const digits = units.toString().padStart(places + 1, '0');
  return trim(`${digits.slice(0, -places)}.${digits.slice(-places)}`);
};
/** A floating-point figure of the generator as an exact decimal string with `places` places. */
export const fixed = (value: number, places: number) =>
  write(BigInt(Math.max(0, Math.round(value * 10 ** places))), places);

export const quoteUsd = (pool: PoolDefinition) => write(QUOTE_USD_CENTS[pool.quote.symbol] ?? 100n, 2);
/** The pool price at a time: one base token in the quote token, as a whole number of 10^-14. */
const poolUnitsAt = (pool: PoolDefinition, time: number) =>
  (priceUnitsAt(pool, time, USD_PLACES) * 10n ** BigInt(POOL_PLACES - USD_PLACES) * 100n) /
  (QUOTE_USD_CENTS[pool.quote.symbol] ?? 100n);
export const poolPriceAt = (pool: PoolDefinition, time: number) => write(poolUnitsAt(pool, time), POOL_PLACES);
export const usdPriceAt = (pool: PoolDefinition, time: number) =>
  write(priceUnitsAt(pool, time, USD_PLACES), USD_PLACES);

/** The last trade at or before `time`: the pool's figures move only when it trades. */
export const lastTrade = (pool: PoolDefinition, time: number) => time - (time % pool.tradeEvery);

/** The trade times in `[from, to)`, at most `limit` of them spread evenly, oldest first. */
export const tradesIn = (pool: PoolDefinition, from: number, to: number, limit: number) => {
  const first = Math.ceil(Math.max(from, pool.createdAt) / pool.tradeEvery) * pool.tradeEvery;
  if (first >= to) return [];
  const count = Math.floor((to - 1 - first) / pool.tradeEvery) + 1;
  const stride = Math.max(1, Math.ceil(count / limit));
  const times: number[] = [];
  for (let index = 0; index < count; index += stride) times.push(first + index * pool.tradeEvery);
  const last = first + (count - 1) * pool.tradeEvery;
  if (times[times.length - 1] !== last) times.push(last);
  return times;
};

const inGap = (traits: PoolTraits, startedAt: number, from: number, to: number) =>
  traits.gap && from < startedAt - GAP.to && to > startedAt - GAP.from;

/**
 * The candle of the bucket that opens at `start`, from the trades up to `upTo` (the forming candle stops at now). A
 * bucket inside the stretch with no data is `missing`; one that only touches it is `partial`.
 */
const candleAt = (
  pool: PoolDefinition,
  interval: CandleInterval,
  start: number,
  upTo: number,
  traits: PoolTraits,
  startedAt: number,
): Candle => {
  const span = CANDLE_INTERVAL_SECONDS[interval];
  const end = Math.min(start + span, upTo + 1);
  const gapFrom = startedAt - GAP.from;
  const gapTo = startedAt - GAP.to;
  if (inGap(traits, startedAt, start, start + span) && start >= gapFrom && start + span <= gapTo)
    return { time: start, kind: 'missing', coverage: 'missing', reason: 'no-data' };
  const times = tradesIn(pool, start, end, SAMPLES).filter((time) => !inGap(traits, startedAt, time, time + 1));
  if (times.length === 0) return { time: start, kind: 'no_trades', coverage: 'complete' };
  // A candle opens at the close of the one before it, the price of the last trade before the bucket, as the charts of
  // DEX screeners draw it: a bucket with one swap then shows the move that swap made, not a flat line.
  const prices = [
    ...(start > pool.createdAt ? [poolUnitsAt(pool, lastTrade(pool, start - 1))] : []),
    ...times.map((time) => poolUnitsAt(pool, time)),
  ];
  const first = prices[0] ?? 0n;
  const last = prices[prices.length - 1] ?? 0n;
  // biome-ignore lint/complexity/useMathMinMax: bigint, which Math.max and Math.min do not take.
  const high = prices.reduce((a, b) => (b > a ? b : a), first);
  // biome-ignore lint/complexity/useMathMinMax: bigint, which Math.max and Math.min do not take.
  const low = prices.reduce((a, b) => (b < a ? b : a), first);
  // The volume of the bucket is what its swaps were worth (volume that moves with the swaps), from
  // the swaps sampled, scaled up to every swap of the bucket: a forming candle grows with each swap it takes.
  const firstTrade = Math.ceil(Math.max(start, pool.createdAt) / pool.tradeEvery) * pool.tradeEvery;
  const trades = Math.max(0, Math.floor((end - 1 - firstTrade) / pool.tradeEvery) + 1);
  const sampled = times.reduce((sum, time) => sum + tradeValueCents(pool, time), 0n);
  const volume = (sampled * BigInt(Math.max(trades, times.length))) / BigInt(times.length);
  return {
    time: start,
    kind: 'traded',
    coverage: inGap(traits, startedAt, start, start + span) ? 'partial' : 'complete',
    basis: 'swap',
    open: write(first, POOL_PLACES),
    high: write(high, POOL_PLACES),
    low: write(low, POOL_PLACES),
    close: write(last, POOL_PLACES),
    volumeUsd: { status: 'exact', value: write(volume, 2), observedAt: Math.min(end - 1, upTo) },
  };
};

/** Candles that open before `before`, newest `limit` of them, oldest first; and the `before` of the page older. */
export const candlesBefore = (
  pool: PoolDefinition,
  interval: CandleInterval,
  before: number,
  limit: number,
  now: number,
  traits: PoolTraits,
  startedAt: number,
) => {
  const span = CANDLE_INTERVAL_SECONDS[interval];
  const newest = Math.floor((Math.min(before, now + 1) - 1) / span) * span;
  const born = Math.floor(pool.createdAt / span) * span;
  const items: Candle[] = [];
  for (let start = newest; start >= born && items.length < limit; start -= span)
    items.push(candleAt(pool, interval, start, now, traits, startedAt));
  items.reverse();
  const oldest = items[0]?.time ?? newest;
  return { items, older: oldest > born ? oldest : null };
};

/** One swap at a trade time: its side, size and trader follow from the time, so it is the same on every read. */
/** What the swap at a trade time is worth, in US dollars: the same figure for its row and for its candle's volume. */
const tradeValueCents = (pool: PoolDefinition, time: number) =>
  BigInt(Math.round(Number(pool.tvlCents) * 10 ** (-4 + createRandom(pool.noiseSeed ^ time).next() * 2.4)));

export const swapAt = (pool: PoolDefinition, time: number): Swap => {
  const random = createRandom(pool.noiseSeed ^ time);
  const valueCents = tradeValueCents(pool, time);
  // Advance the same seeded stream used to choose the side and trader.
  random.next();
  const valueUsd = Number(valueCents) / 100;
  const priceUsd = Number(usdPriceAt(pool, time));
  const base = valueUsd / priceUsd;
  return {
    id: `${pool.identity.poolKey.value.slice(0, 18)}:${time}`,
    time,
    side: random.chance(0.52) ? 'buy' : 'sell',
    price: poolPriceAt(pool, time),
    base: toBaseUnits(base, pool.base.decimals),
    quote: toBaseUnits(valueUsd / Number(quoteUsd(pool)), pool.quote.decimals),
    valueUsd: { status: 'exact', value: write(valueCents, 2), observedAt: time },
    trader: pool.identity.chain.startsWith('solana:')
      ? null
      : `0x${Array.from({ length: 40 }, () => '0123456789abcdef'[random.int(0, 15)]).join('')}`,
    // Its own stream, so the hash leaves the side and the trader of the swap as they were.
    txHash: txHashOf(pool, time),
  };
};

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A transaction of the pool at `time`: a hash on an EVM chain, a base58 signature on Solana. Pure. */
const txHashOf = (pool: PoolDefinition, time: number) => {
  const random = createRandom((pool.noiseSeed ^ time) + 0x7a5);
  return pool.identity.chain.startsWith('solana:')
    ? Array.from({ length: 88 }, () => BASE58[random.int(0, BASE58.length - 1)]).join('')
    : `0x${Array.from({ length: 64 }, () => '0123456789abcdef'[random.int(0, 15)]).join('')}`;
};

/**
 * The activity of the pool at a trade time: mostly swaps, and one trade in six a provider adding or
 * removing liquidity, half its worth in each token. The figures of the pool still count every trade as a swap.
 */
const activityAt = (pool: PoolDefinition, time: number): Swap => {
  const swap = swapAt(pool, time);
  const slot = Math.floor(time / pool.tradeEvery) % 6;
  if (slot !== 2 && slot !== 5) return swap;
  const valueUsd = swap.valueUsd.status === 'exact' ? Number(swap.valueUsd.value) : 0;
  const base = valueUsd / 2 / Number(usdPriceAt(pool, time));
  return {
    ...swap,
    side: slot === 2 ? 'add' : 'remove',
    base: toBaseUnits(base, pool.base.decimals),
    quote: toBaseUnits(valueUsd / 2 / Number(quoteUsd(pool)), pool.quote.decimals),
  };
};

/** The activity in `(from, to]`, newest first, at most `SWAP_LIMIT`. */
const swapsBetween = (pool: PoolDefinition, from: number, to: number) => {
  const swaps: Swap[] = [];
  for (
    let time = lastTrade(pool, to);
    time > from && time >= pool.createdAt && swaps.length < SWAP_LIMIT;
    time -= pool.tradeEvery
  )
    swaps.push(activityAt(pool, time));
  return swaps;
};

/** The pool's liquidity map changes every five minutes in the mock; the live state says which version it is. */
const liquidityRevisionAt = (time: number) => Math.floor(time / 300);

/** The live state of a pool at `now`, as the snapshot of a subscription sends it. */
export const liveSnapshot = (
  pool: PoolDefinition,
  topic: string,
  interval: CandleInterval,
  now: number,
  revision: number,
  traits: PoolTraits,
  startedAt: number,
): LiveSnapshot => {
  const span = CANDLE_INTERVAL_SECONDS[interval];
  const traded = lastTrade(pool, now);
  return {
    type: 'snapshot',
    topic,
    revision,
    asOf: now,
    state: {
      price: { status: 'exact', value: poolPriceAt(pool, traded), observedAt: now },
      priceUsd: { status: 'exact', value: usdPriceAt(pool, traded), observedAt: now },
      interval,
      candle: candleAt(pool, interval, Math.floor(now / span) * span, now, traits, startedAt),
      swaps: swapsBetween(pool, -1, now),
      liquidityRevision: liquidityRevisionAt(now),
    },
  };
};

/**
 * What changed between `from` and `to`, as one delta, or null when the pool did not trade. A delta carries only what
 * changed, so folding the deltas over a snapshot gives the snapshot of later.
 */
export const liveDelta = (
  pool: PoolDefinition,
  topic: string,
  interval: CandleInterval,
  from: number,
  to: number,
  revision: number,
  traits: PoolTraits,
  startedAt: number,
): LiveDelta | null => {
  const span = CANDLE_INTERVAL_SECONDS[interval];
  const traded = lastTrade(pool, to);
  const newBucket = Math.floor(to / span) !== Math.floor(from / span);
  const liquidityChanged = liquidityRevisionAt(to) !== liquidityRevisionAt(from);
  if (traded <= from && !newBucket && !liquidityChanged) return null;
  const swaps = swapsBetween(pool, from, to);
  return {
    type: 'delta',
    topic,
    revision,
    asOf: to,
    price: { status: 'exact', value: poolPriceAt(pool, traded), observedAt: to },
    priceUsd: { status: 'exact', value: usdPriceAt(pool, traded), observedAt: to },
    candle: candleAt(pool, interval, Math.floor(to / span) * span, to, traits, startedAt),
    ...(swaps.length ? { swaps } : {}),
    ...(liquidityChanged ? { liquidityRevision: liquidityRevisionAt(to) } : {}),
  };
};

/**
 * The base token's security as GoPlus would report it (DI-006): a pure function of the pool. Most tokens pass every
 * check; about one in six has a caution or a danger. The checks are those of the chain: a contract's on an EVM chain,
 * a mint's on Solana. One pool in nine has no answer yet, as a token GoPlus has not read.
 */
/** The chains GoPlus answers for (its `supported_chains`); HyperEVM is not one of them. */
const GOPLUS_CHAINS = new Set([
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'eip155:1',
  'eip155:56',
  'eip155:8453',
  'eip155:4663',
  'eip155:5042',
]);

const securityOf = (pool: PoolDefinition, now: number, index: number): PoolDetail['security'] => {
  if (!GOPLUS_CHAINS.has(pool.identity.chain))
    return { status: 'unavailable', reason: 'GoPlus does not cover this chain yet.' };
  if (index % 9 === 4) return { status: 'unavailable', reason: 'GoPlus has not read this token yet.' };
  const random = createRandom(pool.noiseSeed ^ 0x5ec);
  const solana = pool.identity.chain.startsWith('solana:');
  const risky = random.chance(1 / 6);
  const risk = (danger: number, caution = 0): TokenSecurity['checks'][number]['risk'] => {
    if (!risky) return 'none';
    const roll = random.next();
    return roll < danger ? 'danger' : roll < danger + caution ? 'caution' : 'none';
  };
  const checks: TokenSecurity['checks'] = solana
    ? [
        // GoPlus's Solana answer: the mint's authorities and its Token-2022 extensions.
        { source: 'goplus', check: 'mintable', risk: risk(0.3) },
        { source: 'goplus', check: 'freezable', risk: risk(0.3) },
        { source: 'goplus', check: 'owner-can-change-balance', risk: risk(0.15) },
        { source: 'goplus', check: 'metadata-mutable', risk: risk(0, 0.6) },
        { source: 'goplus', check: 'transfer-fee', risk: risk(0, 0.3) },
        { source: 'goplus', check: 'transfer-hook', risk: risk(0, 0.2) },
      ]
    : [
        // GoPlus's EVM answer. A contract has no freeze authority: pausing every transfer is its nearest.
        { source: 'goplus', check: 'honeypot', risk: risk(0.15) },
        { source: 'goplus', check: 'open-source', risk: risk(0.2) },
        { source: 'goplus', check: 'proxy', risk: risk(0, 0.4) },
        { source: 'goplus', check: 'mintable', risk: risk(0, 0.4) },
        { source: 'goplus', check: 'owner-can-change-balance', risk: risk(0.2) },
        { source: 'goplus', check: 'blacklist', risk: risk(0, 0.4) },
        { source: 'goplus', check: 'transfer-pausable', risk: risk(0.1) },
      ];
  // Solana has no buy or sell tax of a token's own: its transfer fee is a check above.
  const tax = (most: number) =>
    solana
      ? { source: null, value: { status: 'unavailable' as const, reason: 'not-applicable' } }
      : {
          source: 'goplus' as const,
          value: { status: 'exact' as const, value: fixed(risky ? random.next() * most : 0, 1), observedAt: now },
        };
  return {
    status: 'exact',
    value: {
      checks,
      buyTaxPercent: tax(5),
      sellTaxPercent: tax(12),
      holders: { source: 'goplus', value: random.int(120, 48_000) },
      topHoldersPercent: { source: 'goplus', value: fixed(12 + random.next() * (risky ? 70 : 35), 1) },
      lockedLiquidityPercent: random.chance(0.2) ? null : { source: 'goplus', value: fixed(random.next() * 100, 1) },
    },
    observedAt: now,
  };
};

const EMPTY = 'The pool holds no liquidity, so it has no price to trade at.';
/** What can be prepared on the pool: an empty pool takes nothing that needs its price; leaving it always works. */
const actionsOf = (drained: boolean): PoolDetail['actions'] => {
  const needsPrice = (enabled: boolean) =>
    enabled ? { enabled: true as const } : { enabled: false as const, reason: EMPTY };
  return {
    deposit: needsPrice(!drained),
    add: needsPrice(!drained),
    remove: { enabled: true },
    'claim-fees': { enabled: true },
    rebalance: needsPrice(!drained),
    swap: needsPrice(!drained),
    'limit-order': needsPrice(!drained),
  };
};

/** The pool for the workstation: its list row of the last day, its pool price and what a list row does not have. */
export const poolDetail = (
  pool: PoolDefinition,
  now: number,
  traits: PoolTraits,
  index: number,
  siblings: readonly PoolDefinition[] = [],
): PoolDetail => {
  const row = snapshot(pool, now, '1d');
  const traded = lastTrade(pool, now);
  const halfUsd = Number(pool.tvlCents) / 200;
  const priceUsd = Number(usdPriceAt(pool, traded));
  const ok = (value: string) => ({ status: 'exact' as const, value, observedAt: now });
  const drained = traits.drained;
  return {
    pool: drained ? { ...row, tvlUsd: ok('0') } : row,
    poolPrice: ok(poolPriceAt(pool, traded)),
    quotePriceUsd: ok(quoteUsd(pool).toString()),
    reserves: drained
      ? { base: ok('0'), quote: ok('0') }
      : {
          base: ok(toBaseUnits(halfUsd / priceUsd, pool.base.decimals)),
          quote: ok(toBaseUnits(halfUsd / Number(quoteUsd(pool)), pool.quote.decimals)),
        },
    supply: {
      total: ok((pool.totalSupply * 10n ** BigInt(pool.base.decimals)).toString()),
      circulating:
        pool.supplyReview === null
          ? { status: 'unavailable', reason: 'The circulating supply is not reviewed yet.' }
          : ok((pool.circulatingSupply * 10n ** BigInt(pool.base.decimals)).toString()),
    },
    liquidity: drained ? 'none' : 'active',
    orientation: { reason: `${pool.quote.symbol} is the quote: it has the stronger price anchor of the two tokens.` },
    trust: { base: index % 4 === 0 ? 'community_verified' : 'unknown', quote: 'trusted' },
    security: securityOf(pool, now, index),
    intervals: [...CANDLE_INTERVALS],
    actions: actionsOf(drained),
    siblings: siblings.map((sibling) => snapshot(sibling, now, '1d')),
    sources: {},
    asOf: now,
  };
};

/**
 * The other pools of a pool's base token on its chain, the deepest first, as many as a detail lists. The API matches the
 * token by its address; the mock draws a fresh address for every pool, so here a token is its symbol on the chain.
 */
export const siblingsOf = (market: readonly PoolDefinition[], pool: PoolDefinition) =>
  market
    .filter(
      (other) =>
        other !== pool && other.identity.chain === pool.identity.chain && other.base.symbol === pool.base.symbol,
    )
    .sort((a, b) => Number(b.tvlCents - a.tvlCents))
    .slice(0, SIBLING_LIMIT);

// Enough bins either side for the widest preset of the range picker (−50% on a pool drawn in slices of one percent).
const BIN_COUNT = 141;
// A bin pool's book reaches further, as a range there spans many bins, up to what a depth answer carries
// (`DEPTH_BIN_LIMIT`); its liquidity is drawn as the sampled pools' (`bookOf`, read 70 bins either side), thinning to
// the floor past them.
const BOOK_BINS = 199;
const BOOK_SCALE = 70;

/**
 * The liquidity of a book of `2 * half + 1` bins, the price's in the middle, as the sum of the positions LPs hold in
 * it ("not representative of reality"). Read from five Meteora DLMM pools on chain that day
 * (SOL-USDC bin step 4, TRUMP-USDC 10, STONK-SOL 20, JUP-SOL 80, Dacity-SOL 80; 80 bins either side of the active
 * bin): no bin in reach is empty; the book is flat steps, not noise, as each position spreads its deposit over a run
 * of bins (most Spot, some Curve or Bid-ask); it leans to one side of the price more often than not, sometimes nearly
 * all of it; one large position can stand as a wall some bins away; the active bin holds about 1% of it, the 11 bins
 * around the price 7 to 16%, the 41 around it 25 to 60%. This draws the same: a lean, a few dozen positions of sizes
 * from small to large clustered around the price, and now and then a wall.
 */
const bookOf = (random: ReturnType<typeof createRandom>, half: number, scale = half) => {
  const count = 2 * half + 1;
  const book = new Array<number>(count).fill(0);
  // Roughly normal, from -1.5 to 1.5.
  const normal = () => random.next() + random.next() + random.next() - 1.5;
  const lean = normal() * 0.6;
  const add = (from: number, to: number, size: number, kind: number) => {
    const low = Math.max(0, from);
    const high = Math.min(count - 1, to);
    if (high < low) return;
    const middle = (from + to) / 2;
    const reach = Math.max(1, (to - from) / 2);
    for (let bin = low; bin <= high; bin += 1) {
      const far = Math.abs(bin - middle) / reach;
      // Spot, Curve or Bid-ask, as an LP shapes a position.
      const shape = kind < 0.65 ? 1 : kind < 0.85 ? 1 - 0.8 * far : 0.2 + 0.8 * far;
      book[bin] = (book[bin] ?? 0) + (size * shape) / (to - from + 1);
    }
  };
  const positions = random.int(26, 44);
  for (let index = 0; index < positions; index += 1) {
    const width = 3 + Math.floor(random.next() ** 0.6 * 66);
    const centre = Math.round(half + (lean + normal() * 0.9) * scale * 0.75);
    const size = 0.05 + random.next() ** 3;
    add(centre - Math.floor(width / 2), centre + Math.ceil(width / 2) - 1, size * width ** 0.6, random.next());
  }
  if (random.chance(0.45)) {
    const side = random.chance(0.5) ? -1 : 1;
    const at = half + side * random.int(12, Math.floor(scale * 0.7));
    const width = random.int(2, 7);
    add(at, at + width, 1.5 + random.next() * 2.5, 0);
  }
  // A thin floor, as a few wide positions reach every bin in sight, thinning out past the bins the samples read.
  const peak = Math.max(...book);
  return book.map((value, bin) => {
    const past = Math.max(0, Math.abs(bin - half) - scale);
    return value + peak * (0.015 + random.next() * 0.01) * Math.exp(-past / (scale * 0.6));
  });
};

/** The liquidity of the pool in bins around its price. A pool with no price grid has none to show. */
export const poolDepth = (pool: PoolDefinition, now: number, traits: PoolTraits): Depth => {
  const traded = lastTrade(pool, now);
  const price = poolPriceAt(pool, traded);
  if (traits.drained || pool.spacing === null)
    return {
      grid: pool.spacing === null ? 'none' : pool.spacing.kind === 'bin-step' ? 'bins' : 'ticks',
      price,
      bins: [],
      active: null,
      asOf: now,
    };
  const center = Number(price);
  // A bin pool has bins of its bin step; a tick pool is drawn in slices of one percent.
  const step = pool.spacing.kind === 'bin-step' ? pool.spacing.value / 10_000 : 0.01;
  const binned = pool.spacing.kind === 'bin-step';
  const half = Math.floor((binned ? BOOK_BINS : BIN_COUNT) / 2);
  // The bin edges stand on a grid of the step from a fixed origin, so they do not slide with every tick of the price.
  const index0 = Math.floor(Math.log(center) / Math.log(1 + step));
  const random = createRandom(pool.noiseSeed + liquidityRevisionAt(now));
  const tvl = Number(pool.tvlCents) / 100;
  const places = Math.max(6, POOL_PLACES - Math.max(0, Math.ceil(Math.log10(center))));
  const weights = bookOf(random, half, binned ? BOOK_SCALE : half);
  const total = weights.reduce((a, b) => a + b, 0);
  const bins = weights.map((weight, offset) => {
    const low = (1 + step) ** (index0 + offset - half);
    const high = (1 + step) ** (index0 + offset - half + 1);
    const valueUsd = (tvl * weight) / total;
    // Above the price a bin holds the base token, below it the quote token; the bin of the price holds both.
    const baseShare = offset > half ? 1 : offset < half ? 0 : 0.5;
    const priceUsd = Number(usdPriceAt(pool, traded));
    return {
      low: fixed(low, places),
      high: fixed(high, places),
      base: toBaseUnits((valueUsd * baseShare) / priceUsd, pool.base.decimals),
      quote: toBaseUnits((valueUsd * (1 - baseShare)) / Number(quoteUsd(pool)), pool.quote.decimals),
      valueUsd: { status: 'exact' as const, value: fixed(valueUsd, 2), observedAt: now },
    };
  });
  return { grid: pool.spacing.kind === 'bin-step' ? 'bins' : 'ticks', price, bins, active: half, asOf: now };
};

/** Fees and volume a day over the last 30 days, from the list snapshot of each day; a day before the pool has none. */
export const poolAnalytics = (pool: PoolDefinition, now: number): PoolAnalytics => {
  const days = 30;
  const today = Math.floor(now / 86_400) * 86_400;
  const rows = Array.from({ length: days }, (_, index) => {
    const day = today - (days - 1 - index) * 86_400;
    if (day < pool.createdAt) {
      const none = { status: 'unavailable' as const, reason: 'The pool did not exist yet.' };
      return { day, fees: none, volume: none };
    }
    const row = snapshot(pool, day + 86_399, '1d');
    return { day, fees: row.feesUsd, volume: row.volumeUsd };
  });
  const row = snapshot(pool, now, '1d');
  const ratio =
    row.volumeUsd.status === 'exact' && row.tvlUsd.status === 'exact' && Number(row.tvlUsd.value) > 0
      ? {
          status: 'exact' as const,
          value: fixed(Number(row.volumeUsd.value) / Number(row.tvlUsd.value), 4),
          observedAt: now,
        }
      : { status: 'unavailable' as const, reason: 'The liquidity of the pool is not measured.' };
  return {
    windowDays: days,
    feeAprPercent: row.feeAprPercent,
    volumeToTvl: ratio,
    feesUsd: rows.map(({ day, fees }) => ({ day, value: fees })),
    volumeUsd: rows.map(({ day, volume }) => ({ day, value: volume })),
    asOf: now,
  };
};

/** How a range would have done over the lookback: the share of hourly prices inside it, and the fees on that share. */
export const rangeEstimate = (
  pool: PoolDefinition,
  now: number,
  low: string,
  high: string,
  lookbackDays: number,
): RangeEstimate => {
  const from = Math.max(pool.createdAt, now - lookbackDays * 86_400);
  const lowUnits = Number(low);
  const highUnits = Number(high);
  let inside = 0;
  let samples = 0;
  for (let time = from; time <= now; time += 3600) {
    const price = Number(poolPriceAt(pool, time));
    samples += 1;
    if (price >= lowUnits && price <= highUnits) inside += 1;
  }
  const share = samples ? inside / samples : 0;
  const row = snapshot(pool, now, '1d');
  const ok = (value: string) => ({ status: 'exact' as const, value, observedAt: now });
  const width = highUnits / Math.max(lowUnits, 1e-30);
  const concentration = Math.min(40, 1 / Math.max(0.02, Math.log(width)));
  const start = Number(poolPriceAt(pool, from));
  const end = Number(poolPriceAt(pool, now));
  return {
    low,
    high,
    lookbackDays,
    label: 'estimate from past data',
    inRangePercent: samples
      ? ok(fixed(share * 100, 2))
      : { status: 'unavailable', reason: 'The pool has no history yet.' },
    feeAprPercent:
      row.feeAprPercent.status === 'exact'
        ? ok(fixed(Number(row.feeAprPercent.value) * share * concentration, 2))
        : { status: 'unavailable', reason: 'The fees of the pool are not measured.' },
    // A concentrated range loses against holding when the price moves: about the square of the move, scaled by it.
    versusHoldPercent: ok(`-${fixed(Math.min(99, ((end - start) / start) ** 2 * 100 * concentration), 2)}`),
    asOf: now,
  };
};
