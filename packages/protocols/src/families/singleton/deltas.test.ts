import { describe, expect, it } from 'vitest';
import { uniswapLogs } from '../../../tests/uniswap-logs.ts';
import { singletonSwapFlow } from './deltas.ts';

const big = (value: string | number | undefined): bigint => BigInt(value as string);

describe('singletonSwapFlow', () => {
  it('reads the swapper delta as the pool flow with opposite signs', () => {
    // The swapper received token0 and paid token1: the pool received token1.
    expect(singletonSwapFlow(15030770000000000n, -7196779681405860534299n)).toEqual({
      zeroForOne: false,
      amountIn: 7196779681405860534299n,
      amountOut: 15030770000000000n,
    });
  });

  it('agrees with the direction every recorded v4 swap moved its pool price', () => {
    const swaps = uniswapLogs.filter((recorded) => recorded.variant === 'v4' && recorded.previousSqrtPriceX96);
    expect(swaps.map((swap) => swap.chain)).toEqual(['eip155:4663', 'eip155:4663']);
    for (const { args, previousSqrtPriceX96 } of swaps) {
      const flow = singletonSwapFlow(big(args.amount0), big(args.amount1));
      // Selling token1 into the pool raises token1 per token0.
      expect(flow.zeroForOne).toBe(big(args.sqrtPriceX96) < big(previousSqrtPriceX96));
    }
    expect(
      new Set(swaps.map((swap) => singletonSwapFlow(big(swap.args.amount0), big(swap.args.amount1)).zeroForOne)),
    ).toEqual(new Set([true, false]));
  });

  it('refuses amounts that are not a swap', () => {
    expect(() => singletonSwapFlow(1n, 1n)).toThrow(RangeError);
  });
});
