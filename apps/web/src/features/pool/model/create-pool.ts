// DRAFT (owner, 2026-10-23): how a new pool is made on each protocol and version Invictus trades, for the Create pool
// form. Every protocol is asked for different things; what each is asked for, and the choices offered, are from the
// protocols' own contracts, docs and live configs, read on 2026-10-23:
// - Uniswap v2: one fee (0.3%); the first deposit sets the price.
// - Uniswap v3: fee tiers 0.01/0.05/0.3/1% with tick spacing 1/10/60/200; `createPool` then `initialize(sqrtPriceX96)`.
// - Uniswap v4 (developers.uniswap.org, "Create a pool"): `PoolManager.initialize(PoolKey, sqrtPriceX96)`; the key is
//   the two currencies, any fee from 0 to 100% in 0.0001% steps (or the dynamic-fee flag, managed by its hook), a
//   tick spacing and a hook address.
// - PancakeSwap v3: tiers 0.01/0.05/0.25/1% with tick spacing 1/10/50/200.
// - PancakeSwap Infinity (`infinity-core`): CLAMM `CLPoolManager.initialize(PoolKey, sqrtPriceX96)`, tick spacing in
//   the key's parameters; LBAMM `BinPoolManager.initialize(PoolKey, activeId)`, bin step from 1 to `maxBinStep` (100).
//   Both take a static or dynamic fee and an optional hook.
// - Aerodrome Basic (`PoolFactory.createPool(tokenA, tokenB, stable)`): stable at 0.05%, volatile at 0.3%; the first
//   deposit sets the price. Slipstream (`CLFactory`): tick spacings 1, 50, 100, 200, 2000 at 0.01, 0.05, 0.05, 0.3, 1%.
// - Ramses V3 (HyperEVM): a Uniswap V3 fork keyed by tick spacing; its fees are the team's to set, the usual tiers here.
// - Raydium CLMM (`api-v3.raydium.io/main/clmm-config`): each config ties a fee to a tick spacing, one pool per pair
//   and config; the starting price is quote per base. CPMM (`.../cpmm-config`): a fee config, the first deposit sets
//   the price, and trading may open at a later time.
// - Meteora DLMM (docs.meteora.ag, "Creating a liquidity pool"): base fee first, then a bin step it allows, then the
//   initial price, quote per base; both are fixed once made. DAMM v2: initial price, the two amounts, a fee tier, the
//   token fees are collected in, a dynamic fee, and a start time.
// The backend's configs are the truth when it has them (Raydium and Meteora add tiers over time); this list is what
// the form offers until then.

/** How a pool places its liquidity, which decides what its creation asks for. */
export type PoolShape = 'ticks' | 'bins' | 'full-range';

/** One fee the form offers: its percent, and the tick spacing or bin step it comes with when it has one. */
export type FeeOption = { percent: number; spacing?: number };

export type CreateRecipe = {
  protocol: string;
  variant: string;
  shape: PoolShape;
  /** What the choice reads as, under the protocol's name. */
  blurb: string;
  /** The fees offered first; more appear when asked for. */
  fees: readonly FeeOption[];
  /** Further fees of the protocol's configs, shown under "More tiers". */
  moreFees?: readonly FeeOption[];
  /**
   * Where a fee of the user's own can be typed, up to `MAX_CUSTOM_FEE`, with its tick spacing or bin step: the versions
   * whose contracts take any fee (Uniswap v4, PancakeSwap Infinity) or a customizable pool (Meteora DLMM).
   */
  custom?: { maxSpacing: number };
  /** Bin pools: the bin steps offered once a base fee is chosen. */
  binSteps?: (feePercent: number) => readonly number[];
  /** Aerodrome Basic: the curve, stable or volatile, which is also its fee. */
  curve?: boolean;
  /** True where the first deposit sets the price, so both amounts are asked for instead of a price. */
  priceByDeposit?: boolean;
  /** True where a hook contract can be attached, and with it a dynamic fee. */
  hooks?: boolean;
  /** Meteora DAMM v2: the token its fees are collected in. */
  feeCollection?: boolean;
  /** Raydium CPMM, Meteora DAMM v2: trading may open later than the pool is made. */
  startTime?: boolean;
  /** True where a deposit is part of making the pool (DAMM v2 asks for both amounts with its price). */
  seed?: boolean;
};

const TICK_TIERS: readonly FeeOption[] = [
  { percent: 0.01, spacing: 1 },
  { percent: 0.05, spacing: 10 },
  { percent: 0.3, spacing: 60 },
  { percent: 1, spacing: 200 },
];
const PANCAKE_TIERS: readonly FeeOption[] = [
  { percent: 0.01, spacing: 1 },
  { percent: 0.05, spacing: 10 },
  { percent: 0.25, spacing: 50 },
  { percent: 1, spacing: 200 },
];
/**
 * Meteora DLMM: a base fee, then the bin steps offered with it. The docs say the bin steps depend on the base fee but
 * publish no table (INFERRED from pools on Meteora): to be read from its preset parameters once the backend has them.
 */
const DLMM_STEPS: Record<string, readonly number[]> = {
  '0.01': [1],
  '0.05': [5],
  '0.1': [10, 20],
  '0.25': [25, 50],
  '0.3': [25, 50, 80],
  '1': [80, 100, 125],
  '2': [100, 200, 250],
  '5': [250, 400],
};
const INFINITY_BIN_STEPS = [1, 5, 10, 25, 50, 100] as const;

const RECIPES: readonly CreateRecipe[] = [
  {
    protocol: 'meteora',
    variant: 'dlmm',
    shape: 'bins',
    blurb: 'Liquidity bins, a base fee and bin step',
    fees: [0.01, 0.05, 0.1, 0.25, 0.3, 1, 2, 5].map((percent) => ({ percent })),
    binSteps: (percent) => DLMM_STEPS[String(percent)] ?? [],
    // A customizable permissionless pair takes its own base fee; the bin step is at most 400 (Meteora docs).
    custom: { maxSpacing: 400 },
  },
  {
    protocol: 'meteora',
    variant: 'damm-v2',
    shape: 'full-range',
    blurb: 'Full range, set price and fee options',
    fees: [0.25, 0.3, 1, 2].map((percent) => ({ percent })),
    moreFees: [4, 6].map((percent) => ({ percent })),
    feeCollection: true,
    hooks: false,
    startTime: true,
    seed: true,
  },
  {
    protocol: 'raydium',
    variant: 'clmm',
    shape: 'ticks',
    blurb: 'Concentrated, a fee tier and tick spacing',
    fees: [
      { percent: 0.01, spacing: 1 },
      { percent: 0.05, spacing: 1 },
      { percent: 0.25, spacing: 60 },
      { percent: 1, spacing: 120 },
    ],
    moreFees: [
      { percent: 0.02, spacing: 1 },
      { percent: 0.03, spacing: 1 },
      { percent: 0.04, spacing: 1 },
      { percent: 0.1, spacing: 10 },
      { percent: 0.15, spacing: 10 },
      { percent: 0.2, spacing: 10 },
      { percent: 0.4, spacing: 60 },
      { percent: 0.6, spacing: 60 },
      { percent: 0.8, spacing: 60 },
      { percent: 2, spacing: 120 },
      { percent: 3, spacing: 120 },
      { percent: 4, spacing: 120 },
    ],
  },
  {
    protocol: 'raydium',
    variant: 'cpmm',
    shape: 'full-range',
    blurb: 'Full range, priced by its first deposit',
    fees: [0.25, 0.3, 1, 2].map((percent) => ({ percent })),
    moreFees: [0.005, 0.03, 0.35, 0.4, 0.5, 0.7, 0.75, 1.5, 2.5, 4].map((percent) => ({ percent })),
    priceByDeposit: true,
    startTime: true,
  },
  {
    protocol: 'uniswap',
    variant: 'v2',
    shape: 'full-range',
    blurb: 'Full range, priced by its first deposit',
    fees: [{ percent: 0.3 }],
    priceByDeposit: true,
  },
  { protocol: 'uniswap', variant: 'v3', shape: 'ticks', blurb: 'Concentrated, a fee tier', fees: TICK_TIERS },
  {
    protocol: 'uniswap',
    variant: 'v4',
    shape: 'ticks',
    blurb: 'Concentrated, any fee, optional hook',
    fees: TICK_TIERS,
    custom: { maxSpacing: 32_767 },
    hooks: true,
  },
  { protocol: 'pancake', variant: 'v3', shape: 'ticks', blurb: 'Concentrated, a fee tier', fees: PANCAKE_TIERS },
  {
    protocol: 'pancake',
    variant: 'infinity-cl',
    shape: 'ticks',
    blurb: 'Concentrated, any fee, optional hook',
    fees: PANCAKE_TIERS,
    custom: { maxSpacing: 32_767 },
    hooks: true,
  },
  {
    protocol: 'pancake',
    variant: 'infinity-bin',
    shape: 'bins',
    blurb: 'Liquidity bins, any fee, optional hook',
    fees: [0.01, 0.05, 0.25, 1].map((percent) => ({ percent })),
    binSteps: () => INFINITY_BIN_STEPS,
    custom: { maxSpacing: 100 },
    hooks: true,
  },
  {
    protocol: 'aerodrome',
    variant: 'v2',
    shape: 'full-range',
    blurb: 'Basic, stable or volatile curve',
    fees: [{ percent: 0.3 }],
    curve: true,
    priceByDeposit: true,
  },
  {
    protocol: 'aerodrome',
    variant: 'slipstream',
    shape: 'ticks',
    blurb: 'Concentrated, a tick spacing',
    fees: [
      { percent: 0.01, spacing: 1 },
      { percent: 0.05, spacing: 50 },
      { percent: 0.05, spacing: 100 },
      { percent: 0.3, spacing: 200 },
      { percent: 1, spacing: 2000 },
    ],
  },
  { protocol: 'ramses', variant: 'v3', shape: 'ticks', blurb: 'Concentrated, a fee tier', fees: TICK_TIERS },
];

/** The versions each chain runs, in the order the form lists them (the market of the mock API, `mocks/data`). */
const ON_CHAIN: Record<string, readonly string[]> = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': ['meteora/dlmm', 'meteora/damm-v2', 'raydium/clmm', 'raydium/cpmm'],
  'eip155:1': ['uniswap/v4', 'uniswap/v3', 'uniswap/v2', 'pancake/v3'],
  'eip155:8453': ['aerodrome/slipstream', 'aerodrome/v2', 'uniswap/v4', 'uniswap/v3', 'pancake/v3'],
  'eip155:4663': ['uniswap/v4', 'uniswap/v3'],
  'eip155:56': ['pancake/infinity-cl', 'pancake/infinity-bin', 'pancake/v3', 'uniswap/v3'],
  'eip155:5042': ['uniswap/v4'],
  'eip155:999': ['ramses/v3'],
};

/** The recipes of a chain, in its order; none for a chain the app does not create pools on. */
export const recipesOf = (chain: string): readonly CreateRecipe[] =>
  (ON_CHAIN[chain] ?? []).flatMap(
    (key) => RECIPES.find((recipe) => `${recipe.protocol}/${recipe.variant}` === key) ?? [],
  );

/** Aerodrome Basic's two curves and their fees (`PoolFactory`: stableFee 5, volatileFee 30, in basis points). */
export const CURVES = [
  { id: 'volatile', label: 'Volatile', percent: 0.3, hint: 'x·y = k, for most pairs' },
  { id: 'stable', label: 'Stable', percent: 0.05, hint: 'x³y + y³x, for pegged pairs' },
] as const;

/** The token a DAMM v2 pool's fees are collected in. */
export const FEE_COLLECTION = [
  { id: 'both', label: 'Base + Quote' },
  { id: 'quote', label: 'Quote only' },
] as const;

/**
 * The highest fee the form takes when one is typed (owner, 2026-10-23: up to 20%). The contracts allow more (Uniswap v4
 * and Infinity up to 100%); a pool above this is not one Invictus helps make.
 */
export const MAX_CUSTOM_FEE = 20;

/** A fee as the form writes it: `0.3%`, `0.005%`. */
export const feeText = (percent: number) => `${Number(percent.toPrecision(6))}%`;

/** An EVM address: what a hook is. */
export const isAddress = (text: string) => /^0x[0-9a-fA-F]{40}$/.test(text);
