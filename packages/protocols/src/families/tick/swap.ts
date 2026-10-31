export type SwapFlow = Readonly<{ zeroForOne: boolean; amountIn: bigint; amountOut: bigint }>;

/**
 * What a swap moved, from the pool's point of view: `amount0` and `amount1` are the pool's balance changes, positive
 * for the token it received and negative for the token it paid. A swap that pays one token for the other has opposite
 * signs; anything else is not a swap.
 */
export function swapFlow(amount0: bigint, amount1: bigint): SwapFlow {
  if (amount0 > 0n && amount1 <= 0n) return { zeroForOne: true, amountIn: amount0, amountOut: -amount1 };
  if (amount1 > 0n && amount0 <= 0n) return { zeroForOne: false, amountIn: amount1, amountOut: -amount0 };
  throw new RangeError('Swap amounts must have opposite signs');
}
