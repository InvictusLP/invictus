import { type SwapFlow, swapFlow } from '../tick/swap.ts';

/**
 * The pool manager's `Swap` event carries the swapper's balance change (negative for what the swapper paid), the
 * opposite sign of a v3 pool's event. This returns the flow from the pool's point of view, as `swapFlow` does.
 */
export function singletonSwapFlow(amount0: bigint, amount1: bigint): SwapFlow {
  return swapFlow(-amount0, -amount1);
}
