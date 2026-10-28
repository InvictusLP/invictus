// The mock market: pools on all seven chains and of every protocol version, generated from a seed. A pool is a fixed
// definition plus a price that moves with time, so the list is alive and every timeframe shows its own change, trend,
// volume and fees. Every amount leaves here as an exact decimal string, and a derived figure (fees, APR, market cap,
// the change of a price) is computed from the figures it depends on, so a row never shows two numbers that disagree.
import type { PoolSummary, PoolTimeframe } from '@/internal/schemas/public';
import { createRandom, type Random } from './random.ts';

type Market = { chain: string; quotes: readonly string[]; protocols: readonly (readonly [string, string])[] };

const CHAINS: readonly Market[] = [
  {
    chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    quotes: ['USDC', 'SOL'],
    protocols: [
      ['meteora', 'dlmm'],
      ['meteora', 'damm-v2'],
      ['raydium', 'clmm'],
      ['raydium', 'cpmm'],
    ],
  },
  {
    chain: 'eip155:1',
    quotes: ['USDC', 'WETH', 'USDT'],
    protocols: [
      ['uniswap', 'v2'],
      ['uniswap', 'v3'],
      ['uniswap', 'v4'],
      ['pancake', 'v3'],
    ],
  },
  {
    chain: 'eip155:8453',
    quotes: ['USDC', 'WETH'],
    protocols: [
      ['uniswap', 'v3'],
      ['uniswap', 'v4'],
      ['aerodrome', 'v2'],
      ['aerodrome', 'slipstream'],
      ['pancake', 'v3'],
    ],
  },
  {
    chain: 'eip155:4663',
    quotes: ['USDG', 'WETH'],
    protocols: [
      ['uniswap', 'v3'],
      ['uniswap', 'v4'],
    ],
  },
  {
    chain: 'eip155:56',
    quotes: ['USDT', 'WBNB'],
    protocols: [
      ['pancake', 'v3'],
      ['pancake', 'infinity-cl'],
      ['pancake', 'infinity-bin'],
      ['uniswap', 'v3'],
    ],
  },
  { chain: 'eip155:5042', quotes: ['USDC'], protocols: [['uniswap', 'v4']] },
  {
    chain: 'eip155:999',
    quotes: ['USDT', 'WHYPE'],
    // The second draw is kept for the market's sake only: see `NOT_ON_CHAIN`.
    protocols: [
      ['ramses', 'v3'],
      ['ramses', 'dlmm'],
    ],
  },
];

// Pools of these versions are identified by a 32-byte id, the others by an address.
const ID_KEYED = new Set(['v4', 'infinity-cl', 'infinity-bin']);
// These have a hook contract; these price by bins; these have neither ticks nor bins.
const HOOKED = new Set(['v4']);
const BINNED = new Set(['dlmm', 'infinity-bin']);
const UNSTEPPED = new Set(['v2', 'cpmm', 'damm-v2']);
/**
 * Versions a protocol does not run on a chain: Ramses runs its DLMM on Robinhood Chain only, and on HyperEVM its V3 and
 * legacy pools (owner, 2026-10-22; Ramses docs, `ramses.xyz/docs/dlmm`). A pool drawn as one is a pool of the
 * protocol's V3 instead, and the bin step it would have drawn is drawn all the same, so every other pool of the market
 * keeps the figures it had.
 */
const NOT_ON_CHAIN: Record<string, string> = { 'eip155:999/ramses/dlmm': 'v3' };
const BIN_STEPS = [1, 5, 10, 25, 50, 100] as const;

// A fee in hundredths of a basis point, its usual tick spacing, and the most a pool of that fee turns over in a day,
// in percent of its liquidity: a cheap pool trades far more of its liquidity than an expensive one.
const FEE_TIERS = [
  { fee: 100, tickSpacing: 1, turnover: 160 },
  { fee: 500, tickSpacing: 10, turnover: 120 },
  { fee: 3000, tickSpacing: 60, turnover: 40 },
  { fee: 10_000, tickSpacing: 200, turnover: 12 },
] as const;

const LAUNCHPADS = [
  { id: 'clanker', name: 'Clanker' },
  { id: 'virtuals', name: 'Virtuals' },
  { id: 'flap', name: 'Flap' },
  { id: 'pons', name: 'Pons' },
  { id: 'poolsfun', name: 'Pools.fun' },
  { id: 'mintclub', name: 'Mint Club' },
] as const;

const SYLLABLES = [
  'ka',
  'zu',
  'mo',
  'ri',
  'ta',
  'ven',
  'lo',
  'pix',
  'dra',
  'no',
  'sha',
  'bel',
  'qu',
  'ox',
  'fi',
  'gra',
];
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const HEX = '0123456789abcdef';
const DAY = 86_400;

export const TIMEFRAME_SECONDS: Record<PoolTimeframe, number> = {
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14_400,
  '1d': DAY,
};

const text = (random: Random, alphabet: string, length: number) =>
  Array.from({ length }, () => alphabet[random.int(0, alphabet.length - 1)]).join('');

/** A whole number of 10^-places as a decimal string: `decimal(123456n, 2)` is `1234.56`. */
export const decimal = (units: bigint, places: number): string => {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0');
  const body = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  return negative ? `-${body}` : body;
};

const token = (random: Random) => {
  const name = Array.from({ length: random.int(2, 3) }, () => random.pick(SYLLABLES)).join('');
  return { symbol: name.slice(0, random.int(3, 5)).toUpperCase(), name: name[0]?.toUpperCase() + name.slice(1) };
};

/** The decimals of a token's base units, as its chain usually has them. */
const decimalsOf = (chain: string, symbol: string) => {
  if (chain.startsWith('solana:')) return symbol === 'USDC' || symbol === 'USDT' ? 6 : 9;
  if (symbol === 'USDC' || symbol === 'USDT' || symbol === 'USDG') return chain === 'eip155:56' ? 18 : 6;
  return 18;
};

/** What does not change about a pool, and the numbers its moving figures are drawn from. */
export type PoolDefinition = Pick<PoolSummary, 'identity' | 'base' | 'quote' | 'spacing' | 'launchpad' | 'hook'> & {
  /** The review of the base token's supply exclusions, or null while there is none. */
  supplyReview: string | null;
  feeHundredthsOfBps: number;
  createdAt: number;
  tokenCreatedAt: number;
  rwa: boolean;
  /** The price the walk moves around, in USD. */
  basePrice: number;
  /** How far the price moves: 1 is an ordinary token. */
  volatility: number;
  /** The seconds between two trades. The pool's figures change only when it trades. */
  tradeEvery: number;
  circulatingSupply: bigint;
  totalSupply: bigint;
  tvlCents: bigint;
  /** A day of volume, in percent of the liquidity. */
  turnoverPercent: number;
  noiseSeed: number;
};

/** The pools of the mock market. `now` is in whole seconds; the same seed and `now` give the same pools. */
export const generatePools = (seed: number, now: number, count = 640): PoolDefinition[] => {
  const random = createRandom(seed);
  return Array.from({ length: count }, (_, index): PoolDefinition => {
    // Most pools are on the chains with the most activity, as in a real market.
    const market = random.chance(0.55) ? random.pick(CHAINS.slice(0, 3)) : random.pick(CHAINS);
    const [protocol, drawn] = random.pick(market.protocols);
    const instead = NOT_ON_CHAIN[`${market.chain}/${protocol}/${drawn}`];
    const variant = instead ?? drawn;
    const quoteSymbol = random.pick(market.quotes);
    const base = token(random);
    const poolKey = market.chain.startsWith('solana:')
      ? { kind: 'account' as const, value: text(random, BASE58, 44) }
      : ID_KEYED.has(variant)
        ? { kind: 'id' as const, value: `0x${text(random, HEX, 64)}` }
        : { kind: 'address' as const, value: `0x${text(random, HEX, 40)}` };
    // A token's address is drawn from its own sequence, so adding it did not move the other figures of the market.
    const address = (addressSeed: number) =>
      market.chain.startsWith('solana:')
        ? text(createRandom(addressSeed), BASE58, 44)
        : `0x${text(createRandom(addressSeed), HEX, 40)}`;
    const tier = random.pick(FEE_TIERS);
    const ageDays = random.chance(0.12) ? random.int(0, 6) : random.int(7, 900);
    // The market cap comes first; the supply and the liquidity follow from it, so a pool's liquidity is a small part
    // of what its token is worth, as in a real market.
    const basePrice = 10 ** (-4 + random.next() * 7.5);
    const marketCap = 10 ** (5.5 + random.next() * 4.8);
    const circulatingSupply = BigInt(Math.max(1, Math.round(marketCap / basePrice)));
    const tvl = marketCap * 10 ** (-2.7 + random.next() * 1.9);
    return {
      identity: { chain: market.chain, protocol, variant, deployment: 'main', poolKey },
      base: {
        chain: market.chain,
        address: address(seed + index * 7919 + 1),
        ...base,
        logoUrl: null,
        decimals: decimalsOf(market.chain, base.symbol),
      },
      // One quote token of a chain has one address, whichever pool it is in.
      quote: {
        chain: market.chain,
        address: address(
          // Kept under 2^31 at each step: a sum past 2^53 loses its last digits, and two quotes of a chain met.
          [...`${market.chain}/${quoteSymbol}`].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 2 ** 31, 7),
        ),
        symbol: quoteSymbol,
        name: quoteSymbol,
        logoUrl: null,
        decimals: decimalsOf(market.chain, quoteSymbol),
      },
      // One pool in ten has a token whose supply exclusions are not reviewed yet: its circulating figures are then
      // unavailable (contract: circulatingNeedsReview). Taken from the index, so no draw of the market moved.
      supplyReview: index % 10 === 9 ? null : `review-${(index % 97) + 1}`,
      feeHundredthsOfBps: tier.fee,
      spacing: UNSTEPPED.has(variant)
        ? null
        : BINNED.has(variant)
          ? { kind: 'bin-step', value: random.pick(BIN_STEPS) }
          : instead && BINNED.has(drawn)
            ? (() => {
                random.pick(BIN_STEPS);
                return { kind: 'tick-spacing' as const, value: tier.tickSpacing };
              })()
            : { kind: 'tick-spacing', value: tier.tickSpacing },
      launchpad: random.chance(0.16) ? random.pick(LAUNCHPADS) : null,
      hook: HOOKED.has(variant) && random.chance(0.4) ? { address: `0x${text(random, HEX, 40)}` } : null,
      createdAt: now - ageDays * DAY - random.int(0, DAY - 1),
      // Half of the tokens were created with their pool; the others existed for a while before it.
      // A token is not created on the stroke of a day: the offset is drawn from the pool's place in the market, so
      // adding it did not move the other figures.
      tokenCreatedAt:
        now - ageDays * DAY - DAY - (random.chance(0.5) ? 0 : random.int(1, 700) * DAY) - ((index * 7919) % DAY),
      rwa: random.chance(0.05),
      basePrice,
      volatility: 0.5 + random.next() * 1.6,
      // Preview pools stay active at second resolution; the cadence is shared by candles, swaps and list prices.
      tradeEvery: random.pick([1, 1, 1, 2, 3, 5]),
      circulatingSupply,
      totalSupply: (circulatingSupply * 100n) / BigInt(random.int(35, 100)),
      tvlCents: BigInt(Math.floor(tvl * 100)),
      turnoverPercent: random.int(1, tier.turnover),
      noiseSeed: index * 7919 + seed,
    };
  });
};

/** A number from -1 to 1 for a whole-number position, the same every time. */
const lattice = (seed: number, position: number) => {
  let t = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(position, 0xc2b2ae35)) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2_147_483_648 - 1;
};

/** Smooth noise from -1 to 1 along a line: the lattice values, eased between whole positions. */
const noise = (seed: number, x: number) => {
  const whole = Math.floor(x);
  const part = x - whole;
  const eased = part * part * (3 - 2 * part);
  return lattice(seed, whole) * (1 - eased) + lattice(seed, whole + 1) * eased;
};

// The price walk: slow swings of days, then hours, minutes and seconds. [period in seconds, weight].
const OCTAVES = [
  [3 * DAY, 0.22],
  [14_400, 0.07],
  [1800, 0.028],
  [240, 0.011],
  [20, 0.004],
  [7, 0.0018],
  [2, 0.0008],
] as const;

/**
 * The pool's price at a time in US dollars, as a whole number of 10^-places. It is a function of time alone: no state is
 * kept. The workstation reads it with more places than the list, so a candle of a cheap token is not a staircase.
 */
export const priceUnitsAt = (pool: PoolDefinition, time: number, places = 6): bigint => {
  let log = 0;
  for (const [index, [period, weight]] of OCTAVES.entries())
    log += weight * noise(pool.noiseSeed + index, time / period);
  return BigInt(Math.max(1, Math.round(pool.basePrice * Math.exp(log * pool.volatility) * 10 ** places)));
};
const priceMicrosAt = (pool: PoolDefinition, time: number): bigint => priceUnitsAt(pool, time, 6);

const TREND_POINTS = 24;

/**
 * The pool as the list shows it at `now`, for one timeframe. The pool's figures move only when it trades, so they are
 * read at its last trade: a busy pool changes on every look, a quiet one stays as it was.
 */
export const snapshot = (pool: PoolDefinition, now: number, timeframe: PoolTimeframe): PoolSummary => {
  const at = now - (now % pool.tradeEvery);
  const span = TIMEFRAME_SECONDS[timeframe];
  const ok = <T>(value: T) => ({ status: 'exact' as const, value, observedAt: at });

  const price = priceMicrosAt(pool, at);
  const points = Array.from({ length: TREND_POINTS }, (_, index) =>
    index === TREND_POINTS - 1
      ? price
      : priceMicrosAt(pool, at - span + Math.floor((span * index) / (TREND_POINTS - 1))),
  );
  const first = points[0] ?? price;
  const existedBefore = pool.createdAt <= at - span;
  const young = { status: 'unavailable' as const, reason: `The pool is younger than ${timeframe}.` };
  /** A circulating figure, or unavailable while the token's supply exclusions are not reviewed. */
  const reviewed = <T>(figure: T) =>
    pool.supplyReview === null
      ? { status: 'unavailable' as const, reason: 'The circulating supply is not reviewed yet.' }
      : figure;

  // The liquidity breathes by a few percent over hours; the volume of a window follows how busy that window was.
  const tvlAt = (time: number) =>
    (pool.tvlCents * BigInt(Math.round(1000 + 45 * noise(pool.noiseSeed + 11, time / 3600)))) / 1000n;
  const volumeAt = (time: number) =>
    (tvlAt(time) *
      BigInt(pool.turnoverPercent) *
      BigInt(span) *
      BigInt(Math.round(1000 + 700 * noise(pool.noiseSeed + 12, time / span)))) /
    (100n * BigInt(DAY) * 1000n);
  const tvlCents = tvlAt(at);
  const tvlBefore = tvlAt(at - span);
  const volumeCents = volumeAt(at);
  const volumeBefore = volumeAt(at - span);
  const feesOf = (volume: bigint) => (volume * BigInt(pool.feeHundredthsOfBps)) / 1_000_000n;
  // APR in hundredths of a percent: the fees of the window over the liquidity, scaled to a year.
  const aprOf = (fees: bigint, tvl: bigint) =>
    tvl === 0n ? 0n : (fees * BigInt(365 * DAY) * 10_000n) / (tvl * BigInt(span));
  const feesCents = feesOf(volumeCents);
  const feesBefore = feesOf(volumeBefore);
  const aprHundredths = aprOf(feesCents, tvlCents);
  const aprBefore = aprOf(feesBefore, tvlBefore);
  /** The change from an earlier figure to a later one, in hundredths of a percent, when there was an earlier one. */
  const changed = (later: bigint, earlier: bigint) =>
    existedBefore && earlier > 0n ? ok(decimal(((later - earlier) * 10_000n) / earlier, 2)) : young;

  const tags: PoolSummary['tags'] = [];
  if (pool.hook && pool.feeHundredthsOfBps >= 3000) tags.push('dynamic-fee');
  if (pool.rwa) tags.push('rwa');
  if (now - pool.createdAt < 7 * DAY) tags.push('new');

  return {
    identity: pool.identity,
    base: pool.base,
    quote: pool.quote,
    feePercent: ok(decimal(BigInt(pool.feeHundredthsOfBps), 4)),
    spacing: pool.spacing,
    launchpad: pool.launchpad,
    hook: pool.hook,
    tags,
    createdAt: ok(pool.createdAt),
    tokenCreatedAt: ok(Math.min(pool.tokenCreatedAt, pool.createdAt)),
    priceUsd: ok(decimal(price, 6)),
    priceChangePercent: existedBefore ? ok(decimal(((price - first) * 10_000n) / first, 2)) : young,
    marketCapUsd: reviewed(ok(decimal((price * pool.circulatingSupply) / 10_000n, 2))),
    // The supply does not change in this market, so the market cap moves exactly as the price does.
    marketCapChangePercent: reviewed(existedBefore ? ok(decimal(((price - first) * 10_000n) / first, 2)) : young),
    fdvUsd: ok(decimal((price * pool.totalSupply) / 10_000n, 2)),
    circulatingPercent: reviewed(ok(decimal((pool.circulatingSupply * 10_000n) / pool.totalSupply, 2))),
    tvlUsd: ok(decimal(tvlCents, 2)),
    tvlChangePercent:
      existedBefore && tvlBefore > 0n ? ok(decimal(((tvlCents - tvlBefore) * 10_000n) / tvlBefore, 2)) : young,
    volumeUsd: ok(decimal(volumeCents, 2)),
    volumeChangePercent:
      existedBefore && volumeBefore > 0n
        ? ok(decimal(((volumeCents - volumeBefore) * 10_000n) / volumeBefore, 2))
        : young,
    feesUsd: ok(decimal(feesCents, 2)),
    feesChangePercent: changed(feesCents, feesBefore),
    feeAprPercent: ok(decimal(aprHundredths, 2)),
    feeAprChangePercent: changed(aprHundredths, aprBefore),
    trend: existedBefore ? ok(points.map((point) => decimal(point, 6))) : young,
    sources: {
      supply: {
        method: pool.identity.chain.startsWith('solana:') ? 'spl-mint-supply' : 'erc20-total-supply',
        exclusions: pool.supplyReview,
      },
    },
  };
};
