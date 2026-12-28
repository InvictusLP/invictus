import { describe, expect, it } from 'vitest';
import { raydiumClmmSwaps } from '../../../tests/index.ts';
import { decodeClmmSwap } from './swap-event.ts';

/** Expected trade fees (bytes 205..221) read directly from each recorded 221-byte SwapEvent. */
const EXPECTED_TRADE_FEES: Readonly<Record<string, Readonly<{ tradeFee0: bigint; tradeFee1: bigint }>>> = {
  '5zHYGKXW2ea7JfWtFQv6U7TcWnjW5R48Rh8XMnaASKXbfMKVkFi7NWWoKUyBWNoHcgn5N1gT8bwmmeQc2DcjZJMN': {
    tradeFee0: 0n,
    tradeFee1: 7700n,
  },
  X5gbSCJiz4hFQ4zPQDBSJ2as5t6xmDEAKqQaj4U5otpoh8ZQaAjPun1hgnPumSUmo9C2AsHLcqzuXN2d2rkGb2W: {
    tradeFee0: 456911n,
    tradeFee1: 0n,
  },
  '5tjhuPd8JhRMFPayKMyAVzw3Zvcv5Xonv8AtQ9sBcemi5ufZZS8Uc9xBs2WEW8AT2kFPd3FKFqyFfmjzooYn2RDJ': {
    tradeFee0: 0n,
    tradeFee1: 9805n,
  },
  '4KH5nfdkfGSUGZ4udLFwLPKGFFPBfYCnjSF8M79qBG5YEcddaiGqdDhrkzshUdzySBCu5V5fSfNkNeZ9xGxL2Mw6': {
    tradeFee0: 0n,
    tradeFee1: 38089n,
  },
};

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
    const fees = EXPECTED_TRADE_FEES[swap.signature];
    expect(fees).toBeDefined();
    expect(event.tradeFee0).toBe(fees?.tradeFee0);
    expect(event.tradeFee1).toBe(fees?.tradeFee1);
  });

  const good = raydiumClmmSwaps.swaps[0]?.event ?? new Uint8Array();

  it('refuses another event, a wrong length (including 205-byte outdated layout) and a flag that is not a boolean', () => {
    const other = Uint8Array.from(good);
    other[3] = (other[3] ?? 0) ^ 1;
    expect(decodeClmmSwap(other)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(decodeClmmSwap(good.subarray(0, 205))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    expect(decodeClmmSwap(good.subarray(0, 220))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    expect(decodeClmmSwap(Uint8Array.of(...good, 0))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    const flag = Uint8Array.from(good);
    flag[168] = 2;
    expect(decodeClmmSwap(flag)).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
  });
});
