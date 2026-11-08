import { base58 } from '../../decode/base58.ts';
import { checkEvent, type EventDecodeResult, eventFailure, readBool } from '../../decode/event.ts';

/** `sha256("event:Swap2Evt")[..8]` of the program (Anchor's event discriminator). */
const SWAP2 = Uint8Array.of(46, 116, 82, 215, 148, 27, 84, 77);
const SIZE = 155;

/** What the program emitted for one swap (`Swap2Evt`); the amounts are base units of the token named by the flags. */
export type DlmmSwap = Readonly<{
  pool: string;
  /** The account that swapped. */
  trader: string;
  startBinId: number;
  endBinId: number;
  swapForY: boolean;
  /** The fee rate charged, in parts per 10^9. */
  feeRate: bigint;
  amountIn: bigint;
  /** Input the pool did not take. */
  amountLeft: bigint;
  amountOut: bigint;
  /** The liquidity providers' share of the fee. */
  mmFee: bigint;
  protocolFee: bigint;
  limitOrderFee: bigint;
  /** The host's cut, taken out of the protocol's share. */
  hostFee: bigint;
  feesOnInput: boolean;
  feesOnTokenX: boolean;
}>;

/** Decodes a `Swap2Evt` from its event data (the 8-byte discriminator, then the fields). */
export function decodeDlmmSwap(data: Uint8Array): EventDecodeResult<DlmmSwap> {
  const refused = checkEvent(data, SWAP2, 'Swap2Evt', SIZE);
  if (refused) return { ok: false, error: refused };
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const swapForY = readBool(data[80] as number);
  const feesOnInput = readBool(data[153] as number);
  const feesOnTokenX = readBool(data[154] as number);
  if (swapForY === undefined || feesOnInput === undefined || feesOnTokenX === undefined) {
    return eventFailure('malformed-data', 'a flag is not 0 or 1');
  }
  const u64 = (at: number) => v.getBigUint64(at, true);
  return {
    ok: true,
    event: {
      pool: base58(data.subarray(8, 40)),
      trader: base58(data.subarray(40, 72)),
      startBinId: v.getInt32(72, true),
      endBinId: v.getInt32(76, true),
      swapForY,
      feeRate: u64(81) | (u64(89) << 64n),
      amountIn: u64(97),
      amountLeft: u64(105),
      amountOut: u64(113),
      mmFee: u64(121),
      protocolFee: u64(129),
      limitOrderFee: u64(137),
      hostFee: u64(145),
      feesOnInput,
      feesOnTokenX,
    },
  };
}
