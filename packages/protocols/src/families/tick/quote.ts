import { MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK, sqrtPriceToTick, tickToSqrtPrice } from './sqrt-price.ts';
import { computeSwapStep } from './swap-step.ts';

const MAX_UINT128 = (1n << 128n) - 1n;

/** An initialised tick and the net liquidity added when the price crosses it upward. */
export type InitialisedTick = Readonly<{ tick: number; liquidityNet: bigint }>;

/** A pool's price state: the tick is the one the pool holds, which can sit one below the exact price boundary. */
export type TickPoolState = Readonly<{ sqrtPrice: bigint; tick: number; liquidity: bigint }>;

export type SwapQuote = TickPoolState & Readonly<{ amountIn: bigint; amountOut: bigint }>;

/**
 * Swaps across initialised ticks like the pool's own loop. `ticks` is sorted ascending and unique. A positive
 * `amountSpecified` is an exact input, a negative one an exact output; `amountIn` includes the fee. The returned tick follows the pool's own rule after a crossing
 * (one below the boundary when going down) and is the tick of the price otherwise; a swap that ends on an exact
 * boundary can differ by one from a pool whose bitmap word ends elsewhere, the price and liquidity never do. The swap stops at
 * `sqrtPriceLimit` or when the amount is spent. Costs O(log n + crossings).
 */
export function quoteSwap(
  state: TickPoolState,
  ticks: readonly InitialisedTick[],
  fee: number,
  zeroForOne: boolean,
  amountSpecified: bigint,
  sqrtPriceLimit: bigint,
): SwapQuote {
  if (amountSpecified === 0n) throw new RangeError('Swap amount must not be zero');
  const limitOk = zeroForOne
    ? sqrtPriceLimit < state.sqrtPrice && sqrtPriceLimit > MIN_SQRT_PRICE
    : sqrtPriceLimit > state.sqrtPrice && sqrtPriceLimit < MAX_SQRT_PRICE;
  if (!limitOk) throw new RangeError('Sqrt price limit on the wrong side or out of range');
  if (state.liquidity < 0n || state.liquidity > MAX_UINT128) throw new RangeError('Liquidity out of range');

  const exactIn = amountSpecified > 0n;
  let { sqrtPrice, tick, liquidity } = state;
  // Index of the first initialised tick above the pool tick.
  let index = upperBound(ticks, tick);
  let remaining = amountSpecified;
  let amountIn = 0n;
  let amountOut = 0n;

  while (remaining !== 0n && sqrtPrice !== sqrtPriceLimit) {
    const next = zeroForOne ? ticks[index - 1] : ticks[index];
    const tickNext = next?.tick ?? (zeroForOne ? MIN_TICK : MAX_TICK);
    const sqrtNext = tickToSqrtPrice(tickNext);
    const target = (zeroForOne ? sqrtNext < sqrtPriceLimit : sqrtNext > sqrtPriceLimit) ? sqrtPriceLimit : sqrtNext;
    const step = computeSwapStep(sqrtPrice, target, liquidity, remaining, fee);
    const stepIn = step.amountIn + step.feeAmount;
    amountIn += stepIn;
    amountOut += step.amountOut;
    remaining += exactIn ? -stepIn : step.amountOut;
    const start = sqrtPrice;
    sqrtPrice = step.sqrtPrice;
    if (sqrtPrice === sqrtNext) {
      if (next) {
        liquidity += zeroForOne ? -next.liquidityNet : next.liquidityNet;
        if (liquidity < 0n || liquidity > MAX_UINT128) throw new RangeError('Liquidity out of range');
        index += zeroForOne ? -1 : 1;
      }
      tick = zeroForOne ? tickNext - 1 : tickNext;
    } else if (sqrtPrice !== start) {
      tick = sqrtPriceToTick(sqrtPrice);
    }
  }
  return { sqrtPrice, tick, liquidity, amountIn, amountOut };
}

function upperBound(ticks: readonly InitialisedTick[], tick: number): number {
  let low = 0;
  let high = ticks.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((ticks[mid] as InitialisedTick).tick <= tick) low = mid + 1;
    else high = mid;
  }
  return low;
}
