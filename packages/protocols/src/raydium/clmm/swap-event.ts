import { base58 } from '../../decode/base58.ts';
import { checkEvent, type EventDecodeResult, eventFailure, readBool } from '../../decode/event.ts';

/** `sha256("event:SwapEvent")[..8]` of the program (Anchor's event discriminator). */
const SWAP = Uint8Array.of(0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2);
const SIZE = 221;

/** What the program logged for one swap (`SwapEvent`); the amounts are the real deltas in base units, unsigned. */
export type ClmmSwap = Readonly<{
  pool: string;
  /** The account that initiated the swap. */
  sender: string;
  tokenAccount0: string;
  tokenAccount1: string;
  amount0: bigint;
  transferFee0: bigint;
  amount1: bigint;
  transferFee1: bigint;
  /** True when token 0 is paid in and token 1 paid out. */
  zeroForOne: boolean;
  /** The pool's state after the swap. */
  sqrtPriceX64: bigint;
  liquidity: bigint;
  tick: number;
  /** The trade fee (liquidity providers, protocol and fund) in each token. */
  tradeFee0: bigint;
  tradeFee1: bigint;
}>;

/**
 * Decodes a `SwapEvent` from its log data (the 8-byte discriminator, then the fields). Another program may log an
 * event of the same name: the caller reads only logs the CLMM program wrote.
 */
export function decodeClmmSwap(data: Uint8Array): EventDecodeResult<ClmmSwap> {
  const refused = checkEvent(data, SWAP, 'SwapEvent', SIZE);
  if (refused) return { ok: false, error: refused };
  const zeroForOne = readBool(data[168] as number);
  if (zeroForOne === undefined) return eventFailure('malformed-data', 'a flag is not 0 or 1');
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (at: number) => v.getBigUint64(at, true);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  return {
    ok: true,
    event: {
      pool: key(8),
      sender: key(40),
      tokenAccount0: key(72),
      tokenAccount1: key(104),
      amount0: u64(136),
      transferFee0: u64(144),
      amount1: u64(152),
      transferFee1: u64(160),
      zeroForOne,
      sqrtPriceX64: u64(169) | (u64(177) << 64n),
      liquidity: u64(185) | (u64(193) << 64n),
      tick: v.getInt32(201, true),
      tradeFee0: u64(205),
      tradeFee1: u64(213),
    },
  };
}
