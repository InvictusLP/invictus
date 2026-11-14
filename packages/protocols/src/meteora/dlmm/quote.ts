import { BINS_PER_ARRAY, type Bin, type BinArray } from './bins.ts';
import { feeInAmount, feeOnAmount, protocolFee, totalFee } from './fee.ts';
import type { LbPair } from './pool.ts';
import { binPrice } from './price.ts';

const U64 = (1n << 64n) - 1n;
const U32 = (1n << 32n) - 1n;
const MIN_BIN_ID = -443_636;
const MAX_BIN_ID = 443_636;
const BASIS_POINTS = 10_000n;

export type QuoteFailure =
  /** The pool is disabled or not yet active. */
  | 'inactive'
  /** Something this quote does not model, so it will not guess: transfer fees, limit orders, a pool with rewards. */
  | 'unsupported'
  /** The swap needs a bin of an array the caller did not supply. */
  | 'liquidity-not-loaded'
  | 'out-of-liquidity'
  | 'overflow';

export type SwapQuote = Readonly<{
  /** Output after the pool's fee, in the output token's base units. */
  amountOut: bigint;
  /** The pool's trading fee, in the token it is taken in. */
  fee: bigint;
  protocolFee: bigint;
  /** The last bin the walk took from; the first is the pool's active bin. */
  lastBinId: number;
}>;
export type QuoteResult = Readonly<{ ok: true; quote: SwapQuote }> | Readonly<{ ok: false; reason: QuoteFailure }>;

/** Thrown inside the walk and turned into a `QuoteResult`; nothing escapes. */
class Stop extends Error {
  readonly reason: QuoteFailure;
  constructor(reason: QuoteFailure) {
    super(reason);
    this.reason = reason;
  }
}

const u64 = (value: bigint): bigint => {
  if (value < 0n || value > U64) throw new Stop('overflow');
  return value;
};

/** (price · amount) >> 64 for a swap of X, (amount << 64) / price for a swap of Y, rounded as asked. */
const mulShr = (x: bigint, y: bigint, up: boolean) => u64((x * y + (up ? (1n << 64n) - 1n : 0n)) >> 64n);
const shlDiv = (x: bigint, y: bigint, up: boolean) => {
  if (y === 0n) throw new Stop('overflow');
  return u64(((x << 64n) + (up ? y - 1n : 0n)) / y);
};
const amountOutAt = (amountIn: bigint, price: bigint, swapForY: boolean) =>
  swapForY ? mulShr(price, amountIn, false) : shlDiv(amountIn, price, false);
const amountInFor = (amountOut: bigint, price: bigint, swapForY: boolean) =>
  swapForY ? shlDiv(amountOut, price, true) : mulShr(amountOut, price, true);

const floorDiv = (a: number, b: number) => Math.floor(a / b);

/**
 * `quote_exact_in` of the program's client, for the pool's own liquidity: walks the bins from the active one, takes
 * each bin's fee (the volatility fee moves with the bin) and returns the amount out, the fee and the protocol's share.
 * `arrays` are the bin arrays around the active bin; a walk that needs a bin outside them stops with
 * `liquidity-not-loaded` rather than assume it is empty. Pools with limit orders on the path, rewards, or token
 * transfer fees are `unsupported`. Pure: `now` is a parameter.
 */
export function quoteExactIn(input: {
  pair: LbPair;
  arrays: readonly BinArray[];
  amountIn: bigint;
  swapForY: boolean;
  now: Readonly<{ timestamp: bigint; slot: bigint }>;
}): QuoteResult {
  try {
    return { ok: true, quote: walk(input) };
  } catch (error) {
    if (error instanceof Stop) return { ok: false, reason: error.reason };
    throw error;
  }
}

function walk({ pair, arrays, amountIn, swapForY, now }: Parameters<typeof quoteExactIn>[0]): SwapQuote {
  const p = pair.parameters;
  if (
    (p.functionType !== 0 && p.functionType !== 2) ||
    (p.collectFeeMode !== 0 && p.collectFeeMode !== 1) ||
    (pair.pairType !== 0 && pair.pairType !== 1 && pair.pairType !== 2 && pair.pairType !== 3)
  )
    throw new Stop('unsupported');
  if (pair.status !== 0) throw new Stop('inactive');
  if (pair.pairType === 1 || pair.pairType === 2) {
    if ((pair.activationType === 0 ? now.slot : now.timestamp) < pair.activationPoint) throw new Stop('inactive');
  }
  if (pair.tokenXProgramFlag !== 0 || pair.tokenYProgramFlag !== 0) throw new Stop('unsupported');
  if (amountIn <= 0n || amountIn > U64) throw new Stop('overflow');
  // The program's `is_support_limit_order`: a pool counts orders unless it runs liquidity mining.
  const supportsOrders = p.functionType === 2 || (p.functionType === 0 && !pair.hasRewards);
  const feeOnInput = p.collectFeeMode === 0 || !swapForY;

  // update_references
  let indexReference = pair.indexReference;
  let volatilityReference = pair.volatilityReference;
  const elapsed = now.timestamp - pair.lastUpdateTimestamp;
  if (elapsed >= BigInt(p.filterPeriod)) {
    indexReference = pair.activeId;
    if (elapsed < BigInt(p.decayPeriod)) {
      const scaled = BigInt(pair.volatilityAccumulator) * BigInt(p.reductionFactor);
      if (scaled > U32) throw new Stop('overflow');
      volatilityReference = Number(scaled / BASIS_POINTS);
    } else volatilityReference = 0;
  }

  const byIndex = new Map(arrays.map((a) => [a.index, a]));
  const binAt = (id: number): Bin => {
    const array = byIndex.get(BigInt(floorDiv(id, BINS_PER_ARRAY)));
    const bin = array?.bins[id - Number(array.index) * BINS_PER_ARRAY];
    if (bin === undefined) throw new Stop('liquidity-not-loaded');
    return bin;
  };

  let activeId = pair.activeId;
  let left = amountIn;
  let out = 0n;
  let fees = 0n;
  let protocol = 0n;
  while (left > 0n) {
    const bin = binAt(activeId);
    const reserve = swapForY ? bin.amountY : bin.amountX;
    // A resting order this swap could fill is not modelled.
    if (
      supportsOrders &&
      bin.limitOrderAskSide !== swapForY &&
      (bin.openOrderAmount > 0n || bin.processedOrderRemaining > 0n)
    )
      throw new Stop('unsupported');
    if (reserve > 0n) {
      const price = bin.price === 0n ? binPrice(activeId, pair.binStep) : bin.price;
      if (price === undefined) throw new Stop('overflow');
      // update_volatility_accumulator for this bin
      const volatility = Math.min(
        volatilityReference + Math.abs(indexReference - activeId) * 10_000,
        p.maxVolatilityAccumulator,
      );
      const step = swapInBin({
        rate: totalFee(pair, volatility),
        protocolShare: p.protocolShare,
        price,
        reserve,
        amountIn: left,
        swapForY,
        feeOnInput,
      });
      if (step.amountIn > 0n) {
        left -= step.amountIn;
        out = u64(out + step.amountOut);
        fees = u64(fees + step.fee);
        protocol = u64(protocol + step.protocolFee);
      }
    }
    if (left > 0n) {
      activeId += swapForY ? -1 : 1;
      if (activeId < MIN_BIN_ID || activeId > MAX_BIN_ID) throw new Stop('out-of-liquidity');
    }
  }
  return { amountOut: out, fee: fees, protocolFee: protocol, lastBinId: activeId };
}

/** `swap_exact_in_quote_at_bin` over a bin's own liquidity. */
export function swapInBin(a: {
  /** The pool's total fee rate for this bin, in parts per 10^9. */
  rate: bigint;
  protocolShare: number;
  price: bigint;
  reserve: bigint;
  amountIn: bigint;
  swapForY: boolean;
  feeOnInput: boolean;
}) {
  const { rate } = a;
  let trading = 0n;
  let excluded = a.amountIn;
  if (a.feeOnInput) {
    trading = feeInAmount(a.amountIn, rate);
    excluded = a.amountIn - trading;
  }
  // The most this bin can pay out, and the input that takes all of it.
  const maxIn = amountInFor(a.reserve, a.price, a.swapForY);
  const takesAll = excluded >= maxIn;
  const fillIn = takesAll ? maxIn : excluded;
  const fillOut = takesAll ? a.reserve : amountOutAt(excluded, a.price, a.swapForY);
  const unfilled = excluded - fillIn;
  let included = a.amountIn;
  if (unfilled > 0n) {
    excluded -= unfilled;
    if (a.feeOnInput) {
      trading = feeOnAmount(excluded, rate);
      included = excluded + trading;
    } else included = excluded;
  }
  let outAfterFee = fillOut;
  if (!a.feeOnInput) {
    trading = feeInAmount(fillOut, rate);
    outAfterFee = fillOut - trading;
  }
  // split_fee with no limit orders: every fee is the pool's, the protocol takes its share.
  const protocol = fillIn === 0n || trading === 0n ? 0n : protocolFee(trading, a.protocolShare);
  return { amountIn: included, amountOut: outAfterFee, fee: trading, protocolFee: protocol };
}
