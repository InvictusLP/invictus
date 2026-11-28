import type { Measured, SwapQuote, SwapQuoteQuery } from '@invictus/contracts';
import { createAmount, createRatio, formatRatio, multiplyRatios, parseRatio, type Ratio } from '@invictus/core';
import { tickPointsSchema, usdFigure } from '@invictus/data';
import { amountOut, type InitialisedTick, MAX_SQRT_PRICE, MIN_SQRT_PRICE, quoteSwap } from '@invictus/protocols';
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
  if (row.family !== 'tick' && row.family !== 'reserve')
    throw new NoQuote('data', 'This pool has no tick grid or reserves; its swap is not quoted yet');
  // The math here is the Uniswap tick family's and the Uniswap v2 pair's: a Solana pool (Raydium, Meteora) has its own
  // rounding, fees and ranges, so it is not quoted with either until a quote with its own math is wired in.
  if (row.caip2.startsWith('solana:')) throw new NoQuote('data', 'Solana pools are not quoted here yet');
  const { state_at: stateAt, base_is_token0: baseIs0 } = row;
  if (stateAt === null || baseIs0 === null) throw new NoQuote('data', 'The pool state is not stored yet');
  const feePpb = row.fee_ppb === null ? undefined : BigInt(row.fee_ppb);
  if (feePpb === undefined || feePpb % PIPS_PER_PPB !== 0n)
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
  const swapped =
    row.family === 'reserve'
      ? reserveSwap(row, baseIs0 === (sold === 'base'), amountIn, feePpb)
      : tickSwap(row, (sold === 'base') === baseIs0, amountIn, feePpb);
  const { out, impact } = swapped;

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
  const feeUnits = (amountIn * (feePpb / PIPS_PER_PPB)) / 1_000_000n;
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
          feePercent: formatRatio(createRatio(feePpb, 10_000_000n), 4, 'toward-zero'),
        },
      ],
    },
    slippagePercent,
    slippageAuto,
    category,
    unverified: (['pays', 'receives'] as const).filter((side) => !trusted(side === 'pays' ? sold : bought)),
    fees: {
      networkUsd: missing('no network fee is stored yet'),
      swapFeePercent: formatRatio(createRatio(feePpb, 10_000_000n), 4, 'toward-zero'),
      swapFeeUsd: wireUsd(feeUnits, sold),
      swapFeeSymbol: soldToken.symbol.slice(0, 16),
    },
    warnings: [],
    expiresAt: now + settings.ttlSeconds,
    asOf: observedAt,
  };
}

/** A tick pool's swap: its stored state and distribution, every initialised tick crossed. */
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
  return { out: result.amountOut, impact: multiplyRatios(shift, PERCENT) };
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
  return { out, impact: multiplyRatios(shift, PERCENT) };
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
