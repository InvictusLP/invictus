import { describe, expect, it } from 'vitest';
import { raydiumClmmSwaps } from '../../../tests/index.ts';
import { decodeClmmSwap } from './swap-event.ts';

describe('decodeClmmSwap', () => {
  // The amounts are the vault movements of each transaction and the pool state the read right after it; both were
  // taken from the chain, not from the event.
  it.each(raydiumClmmSwaps.swaps)('reads the event of $signature', (swap) => {
    const result = decodeClmmSwap(swap.event);
    if (!result.ok) throw new Error(result.error.message);
    const { event } = result;
    expect(event.pool).toBe(raydiumClmmSwaps.pool);
    expect(event.zeroForOne).toBe(swap.zeroForOne);
    expect(swap.zeroForOne ? event.amount0 : event.amount1).toBe(swap.amountIn);
    expect(swap.zeroForOne ? event.amount1 : event.amount0).toBe(swap.amountOut);
    expect(event.sqrtPriceX64).toBe(swap.after.sqrtPriceX64);
    expect(event.tick).toBe(swap.after.tickCurrent);
    expect(event.liquidity).toBe(swap.after.liquidity);
  });

  const good = raydiumClmmSwaps.swaps[0]?.event ?? new Uint8Array();

  it('refuses another event, a wrong length and a flag that is not a boolean', () => {
    const other = Uint8Array.from(good);
    other[3] = (other[3] ?? 0) ^ 1;
    expect(decodeClmmSwap(other)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(decodeClmmSwap(good.subarray(0, 220))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    expect(decodeClmmSwap(Uint8Array.of(...good, 0))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    const flag = Uint8Array.from(good);
    flag[168] = 2;
    expect(decodeClmmSwap(flag)).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
  });
});
