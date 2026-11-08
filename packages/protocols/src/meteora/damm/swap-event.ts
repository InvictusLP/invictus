import { base58 } from '../../decode/base58.ts';
import { checkEvent, type EventDecodeResult, eventFailure, readBool } from '../../decode/event.ts';

/** `sha256("event:EvtSwap2")[..8]` of the program (Anchor's event discriminator). */
const SWAP2 = Uint8Array.of(189, 66, 51, 168, 38, 80, 117, 153);
const SIZE = 188;

/** What the program emitted for one swap (`EvtSwap2`); the amounts are base units. */
export type DammSwap = Readonly<{
  pool: string;
  /** True when token A is paid in and token B paid out. */
  aToB: boolean;
  collectFeeMode: number;
  hasReferral: boolean;
  /** The request: the amount in (exact in, partial fill) or out (exact out), and the limit on the other side. */
  amount0: bigint;
  amount1: bigint;
  swapMode: number;
  /** The input with and without the input token's transfer fee. */
  includedFeeInputAmount: bigint;
  excludedFeeInputAmount: bigint;
  /** Input the pool did not take. */
  amountLeft: bigint;
  outputAmount: bigint;
  /** The pool's square-root price after the swap, Q64.64. */
  nextSqrtPrice: bigint;
  claimingFee: bigint;
  protocolFee: bigint;
  compoundingFee: bigint;
  referralFee: bigint;
  /** The input and the output with the token's transfer fee counted, and the output without it: equal when none is charged. */
  includedTransferFeeAmountIn: bigint;
  includedTransferFeeAmountOut: bigint;
  excludedTransferFeeAmountOut: bigint;
  currentTimestamp: bigint;
  /** The pool's tracked reserves after the swap. */
  reserveAAmount: bigint;
  reserveBAmount: bigint;
}>;

/** Decodes an `EvtSwap2` from its event data (the 8-byte discriminator, then the fields). */
export function decodeDammSwap(data: Uint8Array): EventDecodeResult<DammSwap> {
  const refused = checkEvent(data, SWAP2, 'EvtSwap2', SIZE);
  if (refused) return { ok: false, error: refused };
  const direction = data[40] as number;
  const hasReferral = readBool(data[42] as number);
  if (direction > 1 || hasReferral === undefined) {
    return eventFailure('malformed-data', 'the trade direction is not 0 or 1, or a flag is not 0 or 1');
  }
  if ((data[41] as number) > 2 || (data[59] as number) > 2)
    return eventFailure('malformed-data', 'the collect fee mode or swap mode is outside 0–2');
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (at: number) => v.getBigUint64(at, true);
  return {
    ok: true,
    event: {
      pool: base58(data.subarray(8, 40)),
      aToB: direction === 0,
      collectFeeMode: data[41] as number,
      hasReferral,
      amount0: u64(43),
      amount1: u64(51),
      swapMode: data[59] as number,
      includedFeeInputAmount: u64(60),
      excludedFeeInputAmount: u64(68),
      amountLeft: u64(76),
      outputAmount: u64(84),
      nextSqrtPrice: u64(92) | (u64(100) << 64n),
      claimingFee: u64(108),
      protocolFee: u64(116),
      compoundingFee: u64(124),
      referralFee: u64(132),
      includedTransferFeeAmountIn: u64(140),
      includedTransferFeeAmountOut: u64(148),
      excludedTransferFeeAmountOut: u64(156),
      currentTimestamp: u64(164),
      reserveAAmount: u64(172),
      reserveBAmount: u64(180),
    },
  };
}
