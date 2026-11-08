import { describe, expect, it } from 'vitest';
import { raydiumCpmm, raydiumCpmmSwaps } from '../../../tests/index.ts';
import { decodeCpmmSwap } from './swap-event.ts';

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

describe('decodeCpmmSwap', () => {
  // The fields beside `event` were read from the same transaction's log data by a separate script.
  it.each(raydiumCpmmSwaps)('reads the event of $signature', (swap) => {
    const result = decodeCpmmSwap(bytes(swap.event));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.event).toEqual({
      pool: raydiumCpmm.key,
      inputVaultBefore: BigInt(swap.inputVaultBefore),
      outputVaultBefore: BigInt(swap.outputVaultBefore),
      inputAmount: BigInt(swap.inputAmount),
      outputAmount: BigInt(swap.outputAmount),
      inputTransferFee: BigInt(swap.inputTransferFee),
      outputTransferFee: BigInt(swap.outputTransferFee),
      baseInput: swap.baseInput,
      inputMint: swap.inputMint,
      outputMint: swap.outputMint,
      tradeFee: BigInt(swap.tradeFee),
      creatorFee: BigInt(swap.creatorFee),
      creatorFeeOnInput: swap.creatorFeeOnInput,
    });
  });

  const good = bytes(raydiumCpmmSwaps[0]?.event ?? '');

  it('refuses another event, a wrong length and a flag that is not a boolean', () => {
    const other = Uint8Array.from(good);
    other[7] = (other[7] ?? 0) ^ 1;
    expect(decodeCpmmSwap(other)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(decodeCpmmSwap(good.subarray(1))).toMatchObject({ ok: false });
    expect(decodeCpmmSwap(Uint8Array.of(...good, 0))).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    for (const at of [88, 169]) {
      const flag = Uint8Array.from(good);
      flag[at] = 2;
      expect(decodeCpmmSwap(flag)).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
    }
  });
});
