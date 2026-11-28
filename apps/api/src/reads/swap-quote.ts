import type { Measured, SwapQuote, SwapQuoteQuery } from '@invictus/contracts';
import { createAmount, createRatio, formatRatio, multiplyRatios, parseRatio, type Ratio } from '@invictus/core';
import { tickPointsSchema, usdFigure } from '@invictus/data';
import {
  amountOut,
  type InitialisedTick,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  meteora,
  quoteSwap,
  raydium,
} from '@invictus/protocols';
import { z } from 'zod';
import { addressText } from './address.ts';
import { wireChain } from './chain.ts';
import { type Freshness, missing, priceFigure } from './figure.ts';

type Maybe<T> = T | null;
type Side = 'base' | 'quote';

/** What one tick pool's swap quote reads: its stored state and distribution, both tokens and their prices. */
export type SwapQuoteRow = {
  family: string;
  /** `stable` for a constant-product pool on the stable curve. */
  curve: Maybe<string>;
  caip2: string;
  protocol: string;
  variant: string;
  fee_ppb: Maybe<string>;
  sqrt_price: Maybe<string>;
  tick: Maybe<number>;
  liquidity: Maybe<string>;
  reserve0: Maybe<string>;
  reserve1: Maybe<string>;
  /** The slot of the stored state. */
  state_block: Maybe<string>;
  /** What a protocol keeps beside the columns: a constant-product pool's status, open time and fee settings. */
  extra: unknown;
  state_at: Maybe<string>;
  /** The pool's price base is token0; else token1. */
  base_is_token0: Maybe<boolean>;
  depth_state: 'exact' | 'unavailable' | null;
  depth_reason: Maybe<string>;
  grid: Maybe<string>;
  points: unknown;
  base_address: Maybe<Buffer>;
  base_symbol: Maybe<string>;
  base_name: Maybe<string>;
  base_logo: Maybe<string>;
  base_decimals: Maybe<number>;
  base_trust: string;
  base_category: Maybe<SwapQuote['category']>;
  base_price: Maybe<string>;
  base_price_state: Maybe<string>;
  base_price_reason: Maybe<string>;
  base_price_at: Maybe<string>;
  quote_address: Maybe<Buffer>;
  quote_symbol: Maybe<string>;
  quote_name: Maybe<string>;
  quote_logo: Maybe<string>;
  quote_decimals: Maybe<number>;
  quote_trust: string;
  quote_price: Maybe<string>;
  quote_price_state: Maybe<string>;
  quote_price_reason: Maybe<string>;
  quote_price_at: Maybe<string>;
};

export type SwapQuoteSettings = {
  fresh: Freshness;
  places: number;
  /** Percent by token category, the `api.quote` setting. */
  autoSlippagePercent: Readonly<Record<SwapQuote['category'], string>>;
  /** How long the quote may be shown, seconds. */
  ttlSeconds: number;
};

/** Why the pool cannot be quoted here; the caller answers with it, 422 for the request and 503 for the data. */
export class NoQuote extends Error {
  readonly kind: 'request' | 'data';
  constructor(kind: 'request' | 'data', message: string) {
    super(message);
    this.kind = kind;
  }
}

const LOGO = /^[0-9a-f]{64}$/;
const PIPS_PER_PPB = 1000n;
const PPB = 1_000_000_000n;
const VERIFIED = new Set(['trusted', 'community_verified']);
const PERCENT = createRatio(100n, 1n);

type Priced = { price: Measured<Ratio>; decimals: number; symbol: string };

/**
 * What a swap of the pool's own two tokens would do now, computed in process from the stored state and the pool's own
 * math: a tick pool crosses every initialised tick like the pool does, a constant-product pool applies its pair's
 * `getAmountOut` to the stored reserves. Fails closed: another source, another pair, a family with neither, missing
 * state, distribution, fee, category or a zero output is a `NoQuote`.
 * Figures with no stored source (the network cost, what other sources would give) are `unavailable` with the reason.
 * Costs O(log n + crossings) for n stored ticks, O(1) for a constant-product pool.
 */
export function swapQuote(
  row: SwapQuoteRow,
  query: SwapQuoteQuery,
  sources: readonly string[],
  settings: SwapQuoteSettings,
): SwapQuote {
  if (query.pay !== undefined || query.receive !== undefined || query.counter !== 'quote')
    throw new NoQuote('request', "Only a swap of the pool's own two tokens is quoted here");
  if (!sources.includes('pool')) throw new NoQuote('request', 'Only the pool source is quoted here');
  // The tick and v2 math below is Uniswap's: a Solana pool has its own rounding, fees and ranges, so it is quoted only
  // where its own math is ported (Raydium's constant-product pool, Meteora's DAMM v2), never with these.
  const solana = row.caip2.startsWith('solana:');
  const cpmm = solana && row.protocol === 'raydium' && row.variant === 'cpmm';
  const damm = solana && row.protocol === 'meteora' && row.variant === 'damm-v2';
  const clmm = solana && row.protocol === 'raydium' && row.variant === 'clmm';
  if (solana && !cpmm && !damm && !clmm) throw new NoQuote('data', 'Solana pools are not quoted here yet');
  if (!solana && row.family !== 'tick' && row.family !== 'reserve')
    throw new NoQuote('data', 'This pool has no tick grid or reserves; its swap is not quoted yet');
  const { state_at: stateAt, base_is_token0: baseIs0 } = row;
  if (stateAt === null || baseIs0 === null) throw new NoQuote('data', 'The pool state is not stored yet');
  const feePpb = row.fee_ppb === null ? undefined : BigInt(row.fee_ppb);
  // A Solana pool checks its own fee settings with the program's math.
  if (!cpmm && !damm && !clmm && (feePpb === undefined || feePpb % PIPS_PER_PPB !== 0n))
    throw new NoQuote('data', "The pool's fee is not stored as whole hundredths of a basis point");
  const { base_decimals: baseDecimals, quote_decimals: quoteDecimals, base_category: category } = row;
  if (baseDecimals === null || quoteDecimals === null) throw new NoQuote('data', 'A token decimals is not stored yet');
  if (category === null) throw new NoQuote('data', "The token's fee category is not stored yet");
  const tokens = {
    base: tokenOf(row, 'base', baseDecimals),
    quote: tokenOf(row, 'quote', quoteDecimals),
  };
  if (!tokens.base || !tokens.quote) throw new NoQuote('data', 'A token symbol or name is not stored yet');

  const now = settings.fresh.now;
  const exactness = (observedAt: number): 'exact' | 'stale' =>
    now - observedAt > settings.fresh.staleAfter ? 'stale' : 'exact';
  const observedAt = Number(stateAt);
  const sold: Side = query.sell;
  const bought: Side = sold === 'base' ? 'quote' : 'base';
  const slippageAuto = query.slippage === 'auto';
  const slippagePercent = query.slippage === 'auto' ? settings.autoSlippagePercent[category] : query.slippage;

  const amountIn = BigInt(query.amount);
  if (amountIn <= 0n) throw new NoQuote('request', 'The amount must be above zero');
  const soldIsToken0 = baseIs0 === (sold === 'base');
  const swapped = cpmm
    ? cpmmSwap(row, soldIsToken0, amountIn, BigInt(now))
    : damm
      ? dammSwap(row, soldIsToken0, amountIn, BigInt(now))
      : clmm
        ? clmmSwap(row, soldIsToken0, amountIn, BigInt(now))
        : row.family === 'reserve'
          ? reserveSwap(row, soldIsToken0, amountIn, feePpb as bigint)
          : tickSwap(row, soldIsToken0, amountIn, feePpb as bigint);
  const { out, impact } = swapped;
  const { feeUnits } = swapped;
  const feePercent = formatRatio(swapped.feeRatio, 4, 'toward-zero');

  const price = (side: Side): Measured<Ratio> => {
    const stored = priceFigure(
      {
        price: row[`${side}_price`],
        state: row[`${side}_price_state`],
        reason: row[`${side}_price_reason`],
        at: row[`${side}_price_at`],
      },
      settings.fresh,
    );
    return stored.status === 'exact' || stored.status === 'stale'
      ? { status: stored.status, value: parseRatio(stored.value), observedAt: stored.observedAt }
      : missing(stored.status === 'unavailable' ? stored.reason : 'a token price is not settled');
  };
  const priced = (side: Side): Priced => ({
    price: price(side),
    decimals: (tokens[side] as { decimals: number }).decimals,
    symbol: (tokens[side] as { symbol: string }).symbol,
  });
  const wireUsd = (units: bigint, side: Side) => {
    const { price: unit, decimals } = priced(side);
    const worth = usdFigure([{ amount: createAmount(units, decimals), amountObservedAt: observedAt, price: unit }]);
    return worth.status === 'exact' || worth.status === 'stale'
      ? {
          status: worth.status,
          value: formatRatio(worth.value, settings.places, 'toward-zero'),
          observedAt: worth.observedAt,
        }
      : missing(worth.status === 'unavailable' ? worth.reason : 'a token price is not settled');
  };

  const slip = parseRatio(slippagePercent);
  // The least out is the amount less the slippage, floored to a base unit.
  const minimum = (out * (100n * slip.denominator - slip.numerator)) / (100n * slip.denominator);

  const [baseUnits, quoteUnits] = sold === 'base' ? [amountIn, out] : [out, amountIn];
  const executed = createRatio(quoteUnits * 10n ** BigInt(baseDecimals), baseUnits * 10n ** BigInt(quoteDecimals));
  const soldToken = tokens[sold] as NonNullable<(typeof tokens)['base']>;
  const boughtToken = tokens[bought] as NonNullable<(typeof tokens)['base']>;
  const trusted = (side: Side) => VERIFIED.has(row[`${side}_trust`]);
  return {
    pays: { token: soldToken, units: amountIn.toString(), valueUsd: wireUsd(amountIn, sold) },
    receives: { token: boughtToken, units: out.toString(), valueUsd: wireUsd(out, bought) },
    minimum: minimum.toString(),
    price: formatRatio(executed, settings.places, 'toward-zero'),
    priceImpactPercent: {
      status: exactness(observedAt),
      value: formatRatio(impact, 4, 'toward-zero'),
      observedAt,
    },
    routes: 1,
    savedUsd: missing('only the pool was asked'),
    route: {
      source: 'pool',
      hops: [
        {
          protocol: row.protocol,
          variant: row.variant,
          from: soldToken.symbol.slice(0, 16),
          to: boughtToken.symbol.slice(0, 16),
          sharePercent: '100',
        },
      ],
      compared: [
        {
          source: 'pool',
          receives: out.toString(),
          feePercent,
        },
      ],
    },
    slippagePercent,
    slippageAuto,
    category,
    unverified: (['pays', 'receives'] as const).filter((side) => !trusted(side === 'pays' ? sold : bought)),
    fees: {
      networkUsd: missing('no network fee is stored yet'),
      swapFeePercent: feePercent,
      swapFeeUsd: wireUsd(feeUnits, swapped.feeIn === 'sold' ? sold : bought),
      swapFeeSymbol: (swapped.feeIn === 'sold' ? soldToken : boughtToken).symbol.slice(0, 16),
    },
    warnings: [],
    expiresAt: now + settings.ttlSeconds,
    asOf: observedAt,
  };
}

/** A tick pool's swap: its stored state and distribution, every initialised tick crossed. */
/** The fee a stored rate takes from the input, in input units and as a ratio of percent. */
const feeOf = (amountIn: bigint, feePpb: bigint) => ({
  feeIn: 'sold' as const,
  feeUnits: (amountIn * (feePpb / PIPS_PER_PPB)) / 1_000_000n,
  feeRatio: createRatio(feePpb, 10_000_000n),
});

function tickSwap(row: SwapQuoteRow, zeroForOne: boolean, amountIn: bigint, feePpb: bigint) {
  const { sqrt_price: sqrtText, tick, liquidity } = row;
  if (sqrtText === null || tick === null || liquidity === null)
    throw new NoQuote('data', 'The pool state is not stored yet');
  if (row.depth_state === null) throw new NoQuote('data', 'The distribution is not stored yet');
  if (row.depth_state === 'unavailable')
    throw new NoQuote('data', row.depth_reason ?? 'The distribution is unavailable');
  const points = tickPointsSchema.safeParse(row.points);
  if (!points.success || row.grid !== 'ticks') throw new NoQuote('data', 'The stored distribution is not readable');
  const before = BigInt(sqrtText);
  const ticks: InitialisedTick[] = points.data.map(({ tick: at, net }) => ({ tick: at, liquidityNet: BigInt(net) }));
  let result: ReturnType<typeof quoteSwap>;
  try {
    result = quoteSwap(
      { sqrtPrice: before, tick, liquidity: BigInt(liquidity) },
      ticks,
      Number(feePpb / PIPS_PER_PPB),
      zeroForOne,
      amountIn,
      zeroForOne ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n,
    );
  } catch (error) {
    if (error instanceof RangeError) throw new NoQuote('data', 'The stored pool state cannot be swapped against');
    throw error;
  }
  if (result.amountIn < amountIn)
    throw new NoQuote('data', "The amount is more than the pool's stored liquidity can take");
  if (result.amountOut <= 0n) throw new NoQuote('request', 'The amount is too small to receive anything');
  // Price impact: how far the seller's price moved, the fee apart.
  const moved = createRatio(result.sqrtPrice * result.sqrtPrice, before * before);
  const shift = createRatio(
    moved.numerator >= moved.denominator ? moved.numerator - moved.denominator : moved.denominator - moved.numerator,
    zeroForOne ? moved.denominator : moved.numerator,
  );
  return { out: result.amountOut, impact: multiplyRatios(shift, PERCENT), ...feeOf(amountIn, feePpb) };
}

/**
 * A constant-product pool's swap: the pair's own `getAmountOut` on the stored reserves. The price impact is how far the
 * pool's spot price moves once the input less the fee is in, `1 − ((rOut − out)·rIn) / ((rIn + kept)·rOut)`.
 */
function reserveSwap(row: SwapQuoteRow, soldIsToken0: boolean, amountIn: bigint, feePpb: bigint) {
  if (row.curve === 'stable') throw new NoQuote('data', 'A stable-curve pool is not quoted yet');
  if (row.reserve0 === null || row.reserve1 === null) throw new NoQuote('data', 'The pool reserves are not stored yet');
  const [reserve0, reserve1] = [BigInt(row.reserve0), BigInt(row.reserve1)];
  const [reserveIn, reserveOut] = soldIsToken0 ? [reserve0, reserve1] : [reserve1, reserve0];
  if (reserveIn <= 0n || reserveOut <= 0n) throw new NoQuote('data', 'The pool holds no reserve to swap against');
  const out = amountOut(amountIn, reserveIn, reserveOut, feePpb);
  if (out <= 0n) throw new NoQuote('request', 'The amount is too small to receive anything');
  const kept = amountIn * (PPB - feePpb);
  const before = reserveOut * (reserveIn * PPB + kept);
  const shift = createRatio(before - (reserveOut - out) * reserveIn * PPB, before);
  return { out, impact: multiplyRatios(shift, PERCENT), ...feeOf(amountIn, feePpb) };
}

const cpmmExtra = z.strictObject({
  status: z.int().min(0).max(255),
  openTime: z.string().regex(/^[0-9]{1,20}$/),
  token0Program: z.string(),
  token1Program: z.string(),
  creatorFeeRate: z.string().regex(/^[0-9]{1,20}$/),
  enableCreatorFee: z.boolean(),
  creatorFeeOn: z.int().min(0).max(2),
});

/**
 * A Raydium constant-product pool: the program's `swap_base_input` over the stored reserves (the vaults less the fees
 * the pool holds), with the trade and creator fee rates the indexer stored from its config. A pool whose settings were
 * not stored, a token program with transfer fees or a closed pool is a data refusal, never an estimate.
 */
function cpmmSwap(row: SwapQuoteRow, zeroForOne: boolean, amountIn: bigint, now: bigint) {
  const { reserve0, reserve1, fee_ppb: feePpb } = row;
  if (reserve0 === null || reserve1 === null) throw new NoQuote('data', 'The pool state is not stored yet');
  const extra = cpmmExtra.safeParse(row.extra);
  if (!extra.success || feePpb === null || BigInt(feePpb) % PIPS_PER_PPB !== 0n)
    throw new NoQuote('data', "The pool's fee settings are not stored yet");
  const [r0, r1] = [BigInt(reserve0), BigInt(reserve1)];
  const result = raydium.quoteBaseInput({
    pool: {
      ammConfig: '',
      token0Vault: '',
      token1Vault: '',
      token0Mint: '',
      token1Mint: '',
      observationKey: '',
      token0Program: extra.data.token0Program,
      token1Program: extra.data.token1Program,
      status: extra.data.status,
      lpSupply: 0n,
      protocolFees0: 0n,
      protocolFees1: 0n,
      fundFees0: 0n,
      fundFees1: 0n,
      creatorFees0: 0n,
      creatorFees1: 0n,
      openTime: BigInt(extra.data.openTime),
      creatorFeeOn: extra.data.creatorFeeOn,
      enableCreatorFee: extra.data.enableCreatorFee,
    },
    config: {
      disableCreatePool: false,
      tradeFeeRate: BigInt(feePpb) / PIPS_PER_PPB,
      protocolFeeRate: 0n,
      fundFeeRate: 0n,
      creatorFeeRate: BigInt(extra.data.creatorFeeRate),
    },
    // The stored reserves are the vaults less the held fees, so the quote is given them as vaults holding no fees.
    vault0: r0,
    vault1: r1,
    amountIn,
    zeroForOne,
    now,
  });
  if (!result.ok) throw new NoQuote('data', `This pool cannot be quoted: ${result.reason}`);
  const { quote } = result;
  const [reserveIn, reserveOut] = zeroForOne ? [r0, r1] : [r1, r0];
  const creatorOnInput = extra.data.creatorFeeOn === 0 || (extra.data.creatorFeeOn === 1 ? zeroForOne : !zeroForOne);
  const creatorFee = extra.data.enableCreatorFee ? quote.creatorFee : 0n;
  const feeUnits = quote.tradeFee + (creatorOnInput ? creatorFee : 0n);
  // The input less its fees enters the reserve; the output before the creator fee leaves it.
  const inLess = amountIn - feeUnits;
  const grossOut = quote.amountOut + (creatorOnInput ? 0n : creatorFee);
  const [after0, after1] = zeroForOne
    ? [reserveIn + inLess, reserveOut - grossOut]
    : [reserveOut - grossOut, reserveIn + inLess];
  if (quote.amountIn < amountIn)
    throw new NoQuote('data', "The amount is more than the pool's stored liquidity can take");
  if (quote.amountOut <= 0n) throw new NoQuote('request', 'The amount is too small to receive anything');
  // Price impact: how far the seller's price moved, the fee apart.
  const moved = createRatio(after1 * r0, after0 * r1);
  const shift = createRatio(
    moved.numerator >= moved.denominator ? moved.numerator - moved.denominator : moved.denominator - moved.numerator,
    zeroForOne ? moved.denominator : moved.numerator,
  );
  return {
    out: quote.amountOut,
    impact: multiplyRatios(shift, PERCENT),
    feeUnits,
    feeIn: 'sold' as const,
    feeRatio: createRatio(feeUnits * 100n, amountIn),
  };
}

const dammExtra = z.strictObject({
  sqrtMinPrice: z.string().regex(/^[0-9]{1,40}$/),
  sqrtMaxPrice: z.string().regex(/^[0-9]{1,40}$/),
  activationPoint: z.string().regex(/^[0-9]{1,20}$/),
  activationType: z.int().min(0).max(1),
  poolStatus: z.int().min(0).max(255),
  tokenAFlag: z.int().min(0).max(255),
  tokenBFlag: z.int().min(0).max(255),
  collectFeeMode: z.int().min(0).max(255),
  feeVersion: z.int().min(0).max(255),
  dynamicFee: z.boolean(),
  numberOfPeriod: z.int().min(0),
  protocolFeePercent: z.int().min(0).max(100),
});

/**
 * A Meteora DAMM v2 pool: its own `get_swap_result_from_exact_input` over the stored price, liquidity and range, with
 * the base fee the indexer kept. A pool with a scheduled or dynamic fee, a compounding pool, a token program with
 * rules this does not model, or one not yet active is refused, never estimated.
 */
function dammSwap(row: SwapQuoteRow, soldIsToken0: boolean, amountIn: bigint, now: bigint) {
  const zeroForOne = soldIsToken0;
  const { sqrt_price: sqrt, liquidity, fee_ppb: feePpb } = row;
  if (sqrt === null || liquidity === null) throw new NoQuote('data', 'The pool state is not stored yet');
  const extra = dammExtra.safeParse(row.extra);
  if (!extra.success || feePpb === null) throw new NoQuote('data', "The pool's fee settings are not stored yet");
  const e = extra.data;
  const stored = BigInt(sqrt);
  // The state keeps the square-root price shifted to Q96, exactly; the pool's is Q64.64.
  if ((stored & 0xffff_ffffn) !== 0n) throw new NoQuote('data', 'The stored pool price is not readable');
  // An activation by slot is compared with the slot of the stored state; one by time with the clock.
  const currentPoint = e.activationType === 0 ? BigInt(row.state_block ?? '0') : now;
  const result = meteora.quoteDammExactIn({
    pool: {
      tokenAMint: '',
      tokenBMint: '',
      tokenAVault: '',
      tokenBVault: '',
      liquidity: BigInt(liquidity),
      permanentLockLiquidity: 0n,
      sqrtMinPrice: BigInt(e.sqrtMinPrice),
      sqrtMaxPrice: BigInt(e.sqrtMaxPrice),
      sqrtPrice: stored >> 32n,
      activationPoint: BigInt(e.activationPoint),
      activationType: e.activationType,
      poolStatus: e.poolStatus,
      tokenAFlag: e.tokenAFlag,
      tokenBFlag: e.tokenBFlag,
      collectFeeMode: e.collectFeeMode,
      poolType: 0,
      feeVersion: e.feeVersion,
      tokenAAmount: 0n,
      tokenBAmount: 0n,
      layoutVersion: 0,
      protocolAFee: 0n,
      protocolBFee: 0n,
      fee: {
        cliffFeeNumerator: BigInt(feePpb),
        baseFeeMode: 0,
        numberOfPeriod: e.numberOfPeriod,
        periodFrequency: 0n,
        reductionFactor: 0n,
        protocolFeePercent: e.protocolFeePercent,
        referralFeePercent: 0,
        compoundingFeeBps: 0,
        dynamicFee: e.dynamicFee,
      },
    },
    amountIn,
    aToB: zeroForOne,
    currentPoint,
  });
  if (!result.ok) throw new NoQuote('data', `This pool cannot be quoted: ${result.reason}`);
  const { quote } = result;
  const feeOnInput = e.collectFeeMode === 1 && !zeroForOne;
  if (quote.amountIn < amountIn)
    throw new NoQuote('data', "The amount is more than the pool's stored liquidity can take");
  if (quote.amountOut <= 0n) throw new NoQuote('request', 'The amount is too small to receive anything');
  // Prices are the square of the root, so the move is the square of the root's, the fee apart.
  const moved = createRatio(quote.sqrtPrice * quote.sqrtPrice, (stored >> 32n) * (stored >> 32n));
  const shift = createRatio(
    moved.numerator >= moved.denominator ? moved.numerator - moved.denominator : moved.denominator - moved.numerator,
    zeroForOne ? moved.denominator : moved.numerator,
  );
  return {
    out: quote.amountOut,
    impact: multiplyRatios(shift, PERCENT),
    feeUnits: quote.fee,
    feeIn: feeOnInput ? ('sold' as const) : ('received' as const),
    feeRatio: createRatio(BigInt(feePpb), 10_000_000n),
  };
}

const clmmExtra = z.strictObject({
  status: z.int().min(0).max(255),
  openTime: z.string().regex(/^[0-9]{1,20}$/),
  feeOn: z.int().min(0).max(2),
  hasDynamicFee: z.boolean(),
  tickSpacing: z.int().min(1).max(32_767),
});

/**
 * A Raydium concentrated pool: the program's `swap` over the stored price and liquidity and the stored initialised
 * ticks (every one of them: the indexer stores a distribution only when it is whole), with the trade fee rate of the
 * pool's config. The pool's bitmap is rebuilt from the stored ticks, which marks exactly the arrays that hold one; a
 * walk that reaches an array outside the pool's own bitmap range, a pool with a dynamic fee or resting orders, or one
 * not yet open is refused, never estimated.
 */
function clmmSwap(row: SwapQuoteRow, zeroForOne: boolean, amountIn: bigint, now: bigint) {
  const { sqrt_price: sqrt, tick, liquidity, fee_ppb: feePpb } = row;
  if (sqrt === null || tick === null || liquidity === null)
    throw new NoQuote('data', 'The pool state is not stored yet');
  const extra = clmmExtra.safeParse(row.extra);
  if (!extra.success || feePpb === null || BigInt(feePpb) % PIPS_PER_PPB !== 0n)
    throw new NoQuote('data', "The pool's fee settings are not stored yet");
  if (row.depth_state === null) throw new NoQuote('data', 'The distribution is not stored yet');
  if (row.depth_state === 'unavailable')
    throw new NoQuote('data', row.depth_reason ?? 'The distribution is unavailable');
  const points = tickPointsSchema.safeParse(row.points);
  if (!points.success || row.grid !== 'ticks') throw new NoQuote('data', 'The stored distribution is not readable');
  const stored = BigInt(sqrt);
  if ((stored & 0xffff_ffffn) !== 0n) throw new NoQuote('data', 'The stored pool price is not readable');
  const spacing = extra.data.tickSpacing;
  const span = raydium.TICKS_PER_ARRAY * spacing;
  const grouped = new Map<
    number,
    { tick: number; liquidityNet: bigint; liquidityGross: bigint; hasLimitOrders: false }[]
  >();
  const bitmap: bigint[] = Array.from({ length: 16 }, () => 0n);
  for (const point of points.data) {
    const start = raydium.tickArrayStart(point.tick, spacing);
    const net = BigInt(point.net);
    const list = grouped.get(start) ?? [];
    list.push({ tick: point.tick, liquidityNet: net, liquidityGross: net < 0n ? -net : net, hasLimitOrders: false });
    grouped.set(start, list);
    const bit = start / span + 512;
    if (Number.isInteger(bit) && bit >= 0 && bit < 1024)
      bitmap[bit >> 6] = (bitmap[bit >> 6] ?? 0n) | (1n << BigInt(bit & 63));
  }
  const tickArrays = new Map(
    [...grouped].map(([start, ticks]) => [start, { pool: '', startTickIndex: start, ticks }] as const),
  );
  const rate = BigInt(feePpb) / PIPS_PER_PPB;
  const result = raydium.quoteExactInput({
    pool: {
      ammConfig: '',
      tokenMint0: '',
      tokenMint1: '',
      tokenVault0: '',
      tokenVault1: '',
      mintDecimals0: 0,
      mintDecimals1: 0,
      tickSpacing: spacing,
      liquidity: BigInt(liquidity),
      sqrtPriceX64: stored >> 32n,
      tickCurrent: tick,
      protocolFeesToken0: 0n,
      protocolFeesToken1: 0n,
      fundFeesToken0: 0n,
      fundFeesToken1: 0n,
      status: extra.data.status,
      feeOn: extra.data.feeOn,
      openTime: BigInt(extra.data.openTime),
      tickArrayBitmap: bitmap,
      hasRewards: false,
      hasDynamicFee: extra.data.hasDynamicFee,
    },
    config: { protocolFeeRate: 0, tradeFeeRate: Number(rate), tickSpacing: spacing, fundFeeRate: 0 },
    tickArrays,
    amountIn,
    zeroForOne,
    now,
  });
  if (!result.ok) throw new NoQuote('data', `This pool cannot be quoted: ${result.reason}`);
  const { quote } = result;
  if (quote.amountIn < amountIn)
    throw new NoQuote('data', "The amount is more than the pool's stored liquidity can take");
  if (quote.amountOut <= 0n) throw new NoQuote('request', 'The amount is too small to receive anything');
  const before = stored >> 32n;
  const moved = createRatio(quote.sqrtPriceX64 * quote.sqrtPriceX64, before * before);
  const shift = createRatio(
    moved.numerator >= moved.denominator ? moved.numerator - moved.denominator : moved.denominator - moved.numerator,
    zeroForOne ? moved.denominator : moved.numerator,
  );
  return {
    out: quote.amountOut,
    impact: multiplyRatios(shift, PERCENT),
    feeUnits: quote.fee,
    feeIn: 'sold' as const,
    feeRatio: createRatio(BigInt(feePpb), 10_000_000n),
  };
}

function tokenOf(row: SwapQuoteRow, side: Side, decimals: number) {
  const [symbol, name, address, logo] = [
    row[`${side}_symbol`],
    row[`${side}_name`],
    row[`${side}_address`],
    row[`${side}_logo`],
  ];
  if (!symbol || !name) return undefined;
  return {
    chain: wireChain(row.caip2),
    address: address ? addressText(row.caip2, address) : null,
    symbol,
    name,
    logo: logo && LOGO.test(logo) ? logo : null,
    decimals,
  };
}
