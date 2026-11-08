import type { DammPool } from './pool.ts';

const U64 = (1n << 64n) - 1n;
const U128 = (1n << 128n) - 1n;
const FEE_DENOMINATOR = 1_000_000_000n;
/** The most a trade fee may be, by `feeVersion`: 50% for 0, 99% for 1. */
const MAX_FEE_NUMERATOR = [500_000_000n, 990_000_000n] as const;

export type DammFailure =
  | 'inactive'
  | 'unsupported'
  | 'zero-amount'
  | 'overflow'
  | 'insufficient-liquidity'
  | 'out-of-range';

/**
 * What a swap of `amountIn` does, all in base units; `fee` is the trade fee, taken from the input or the output, and
 * `protocolFee` and `referralFee` are the parts of it the protocol and the referrer take (the pool keeps the rest for
 * its providers). The pool's vaults pay `amountOut` to the trader and, when the swap names a referral account, the
 * referral fee on top of it.
 */
export type DammQuote = Readonly<{
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  protocolFee: bigint;
  referralFee: bigint;
  /** The pool's square-root price after the swap, Q64.64. */
  sqrtPrice: bigint;
}>;

export type DammQuoteResult = Readonly<{ ok: true; quote: DammQuote }> | Readonly<{ ok: false; reason: DammFailure }>;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/**
 * `get_swap_result_from_exact_input` of a concentrated-liquidity pool: one price range between `sqrtMinPrice` and
 * `sqrtMaxPrice`, the trade fee out of the input when the pool collects it in token B and token B is the input, out of
 * the output otherwise. `currentPoint` is the slot or the timestamp, whichever the pool's `activationType` names.
 * A pool whose fee changes with time or volatility, that compounds, or whose mints are not the classic token program
 * is `unsupported`, never an estimate.
 */
export function quoteExactIn(input: {
  pool: DammPool;
  amountIn: bigint;
  aToB: boolean;
  currentPoint: bigint;
  /** True when the swap names a referral token account. */
  hasReferral?: boolean;
}): DammQuoteResult {
  const { pool, amountIn, aToB } = input;
  if (pool.poolStatus !== 0 || input.currentPoint < pool.activationPoint) return { ok: false, reason: 'inactive' };
  const maxFee = MAX_FEE_NUMERATOR[pool.feeVersion];
  if (
    maxFee === undefined ||
    pool.collectFeeMode > 1 ||
    pool.tokenAFlag !== 0 ||
    pool.tokenBFlag !== 0 ||
    pool.fee.dynamicFee ||
    pool.fee.numberOfPeriod !== 0
  )
    return { ok: false, reason: 'unsupported' };
  if (amountIn <= 0n) return { ok: false, reason: 'zero-amount' };
  if (amountIn > U64 || pool.liquidity === 0n)
    return { ok: false, reason: amountIn > U64 ? 'overflow' : 'insufficient-liquidity' };

  const feeNumerator = pool.fee.cliffFeeNumerator < maxFee ? pool.fee.cliffFeeNumerator : maxFee;
  const feeOnInput = pool.collectFeeMode === 1 && !aToB;
  const takeFee = (amount: bigint) => ceilDiv(amount * feeNumerator, FEE_DENOMINATOR);

  const inputFee = feeOnInput ? takeFee(amountIn) : 0n;
  const swapIn = amountIn - inputFee;
  const { sqrtPrice, liquidity } = pool;
  let next: bigint;
  let gross: bigint;
  if (aToB) {
    next = ceilDiv(liquidity * sqrtPrice, liquidity + swapIn * sqrtPrice);
    if (next < pool.sqrtMinPrice) return { ok: false, reason: 'out-of-range' };
    gross = (liquidity * (sqrtPrice - next)) >> 128n;
  } else {
    next = sqrtPrice + (swapIn << 128n) / liquidity;
    if (next > U128) return { ok: false, reason: 'overflow' };
    if (next > pool.sqrtMaxPrice) return { ok: false, reason: 'out-of-range' };
    gross = (liquidity * (next - sqrtPrice)) / (sqrtPrice * next);
  }
  if (gross > U64) return { ok: false, reason: 'overflow' };

  const outputFee = feeOnInput ? 0n : takeFee(gross);
  const fee = inputFee + outputFee;
  const protocolShare = (fee * BigInt(pool.fee.protocolFeePercent)) / 100n;
  const referralFee = input.hasReferral ? (protocolShare * BigInt(pool.fee.referralFeePercent)) / 100n : 0n;
  return {
    ok: true,
    quote: {
      amountIn,
      amountOut: gross - outputFee,
      fee,
      protocolFee: protocolShare - referralFee,
      referralFee,
      sqrtPrice: next,
    },
  };
}
