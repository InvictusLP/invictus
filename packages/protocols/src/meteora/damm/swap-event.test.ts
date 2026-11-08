import { describe, expect, it } from 'vitest';
import { meteoraDammSwaps } from '../../../tests/index.ts';
import { decodeDammSwap } from './swap-event.ts';

describe('decodeDammSwap', () => {
  // The vault movements, the price after the swap and the block time were read from the chain, not from the event.
  it.each(meteoraDammSwaps.swaps)('reads the event of $signature', (swap) => {
    const result = decodeDammSwap(swap.event);
    if (!result.ok) throw new Error(result.error.message);
    const { event } = result;
    expect(event.pool).toBe(meteoraDammSwaps.pool);
    expect(event.aToB).toBe(swap.aToB);
    expect(event.hasReferral).toBe(swap.hasReferral);
    expect(event.includedFeeInputAmount).toBe(swap.amountIn);
    // The output vault paid the trader and the referral account.
    expect(event.outputAmount + event.referralFee).toBe(swap.vaultOut);
    expect(event.nextSqrtPrice).toBe(swap.afterSqrtPrice);
    // The event holds the program's clock; the block time is the cluster's estimate and may differ by a second.
    expect(event.currentTimestamp - swap.blockTime).toBeGreaterThanOrEqual(-1n);
    expect(event.currentTimestamp - swap.blockTime).toBeLessThanOrEqual(1n);
  });

  const good = meteoraDammSwaps.swaps[0]?.event ?? new Uint8Array();

  it.each([41, 59])('checks the mode at byte %i', (at) => {
    for (const mode of [0, 1, 2, 3, 255]) {
      const bytes = Uint8Array.from(good);
      bytes[at] = mode;
      const result = decodeDammSwap(bytes);
      if (mode <= 2) {
        expect(result.ok).toBe(true);
        if (result.ok) expect(at === 41 ? result.event.collectFeeMode : result.event.swapMode).toBe(mode);
      } else expect(result).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    }
  });

  it('refuses another event, a wrong length and a direction or flag that is not a boolean', () => {
    const other = Uint8Array.from(good);
    other[0] = (other[0] ?? 0) ^ 1;
    expect(decodeDammSwap(other)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(decodeDammSwap(good.subarray(0, 187))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    expect(decodeDammSwap(Uint8Array.of(...good, 0))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    for (const at of [40, 42]) {
      const bad = Uint8Array.from(good);
      bad[at] = 2;
      expect(decodeDammSwap(bad)).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    }
  });
});
