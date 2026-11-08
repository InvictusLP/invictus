import { describe, expect, it } from 'vitest';
import { meteoraSwaps } from '../../../tests/index.ts';
import { decodeDlmmSwap } from './swap-event.ts';

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

describe('decodeDlmmSwap', () => {
  // The fields beside `event` were read from the same transaction's event data by a separate script.
  it.each(meteoraSwaps)('reads the event of $signature', (swap) => {
    const result = decodeDlmmSwap(bytes(swap.event));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.event).toEqual({
      pool: swap.pool,
      trader: expect.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
      startBinId: swap.startBinId,
      endBinId: swap.endBinId,
      swapForY: swap.swapForY,
      feeRate: BigInt(swap.feeRate),
      amountIn: BigInt(swap.amountIn),
      amountLeft: BigInt(swap.amountLeft),
      amountOut: BigInt(swap.amountOut),
      mmFee: BigInt(swap.mmFee),
      protocolFee: BigInt(swap.protocolFee),
      limitOrderFee: BigInt(swap.limitOrderFee),
      hostFee: BigInt(swap.hostFee),
      feesOnInput: swap.feesOnInput,
      feesOnTokenX: swap.feesOnTokenX,
    });
  });

  const good = bytes(meteoraSwaps[0]?.event ?? '');

  it('refuses another event, a wrong length and a flag that is not a boolean', () => {
    const other = Uint8Array.from(good);
    other[0] = (other[0] ?? 0) ^ 1;
    expect(decodeDlmmSwap(other)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(decodeDlmmSwap(good.subarray(0, good.length - 1))).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
    expect(decodeDlmmSwap(Uint8Array.of(...good, 0))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    for (const at of [80, 153, 154]) {
      const flag = Uint8Array.from(good);
      flag[at] = 2;
      expect(decodeDlmmSwap(flag)).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    }
    expect(decodeDlmmSwap(new Uint8Array())).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
  });
});
