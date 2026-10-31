import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { swapFlow } from './swap.ts';

describe('swapFlow', () => {
  it('reads the token the pool received as the input', () => {
    expect(swapFlow(4684530457148643n, -11214885n)).toEqual({
      zeroForOne: true,
      amountIn: 4684530457148643n,
      amountOut: 11214885n,
    });
    expect(swapFlow(-5n, 7n)).toEqual({ zeroForOne: false, amountIn: 7n, amountOut: 5n });
  });

  it('accepts a zero output and refuses amounts that are not a swap', () => {
    expect(swapFlow(3n, 0n)).toEqual({ zeroForOne: true, amountIn: 3n, amountOut: 0n });
    expect(() => swapFlow(1n, 1n)).toThrow(RangeError);
    expect(() => swapFlow(-1n, -1n)).toThrow(RangeError);
    expect(() => swapFlow(0n, 0n)).toThrow(RangeError);
  });

  it('keeps the input positive and the output not negative for any opposite signs', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: (1n << 128n) - 1n }),
        fc.bigInt({ min: 0n, max: (1n << 128n) - 1n }),
        fc.boolean(),
        (received, paid, zeroForOne) => {
          const flow = zeroForOne ? swapFlow(received, -paid) : swapFlow(-paid, received);
          return flow.zeroForOne === zeroForOne && flow.amountIn === received && flow.amountOut === paid;
        },
      ),
    );
  });
});
