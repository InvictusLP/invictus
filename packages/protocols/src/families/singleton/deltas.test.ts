import { describe, expect, it } from 'vitest';
import { singletonSwapFlow } from './deltas.ts';

describe('singletonSwapFlow', () => {
  it('reads the swapper delta as the pool flow with opposite signs', () => {
    // The swapper received token0 and paid token1: the pool received token1.
    expect(singletonSwapFlow(15030770000000000n, -7196779681405860534299n)).toEqual({
      zeroForOne: false,
      amountIn: 7196779681405860534299n,
      amountOut: 15030770000000000n,
    });
  });

  it('refuses amounts that are not a swap', () => {
    expect(() => singletonSwapFlow(1n, 1n)).toThrow(RangeError);
  });
});
