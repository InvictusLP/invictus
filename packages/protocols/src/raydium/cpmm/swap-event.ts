import { base58 } from '../../decode/base58.ts';
import { checkEvent, type EventDecodeResult, eventFailure, readBool } from '../../decode/event.ts';

/** `sha256("event:SwapEvent")[..8]` of the program (Anchor's event discriminator). */
const SWAP = Uint8Array.of(0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2);
const SIZE = 170;

/** What the program logged for one swap (`SwapEvent`); the amounts are base units. */
export type CpmmSwap = Readonly<{
  pool: string;
  /** The reserves the swap ran against (the vaults without the fees the pool holds). */
  inputVaultBefore: bigint;
  outputVaultBefore: bigint;
  inputAmount: bigint;
  outputAmount: bigint;
  inputTransferFee: bigint;
  outputTransferFee: bigint;
  /** True when the input was fixed (`swap_base_input`), false when the output was. */
  baseInput: boolean;
  inputMint: string;
  outputMint: string;
  tradeFee: bigint;
  creatorFee: bigint;
  creatorFeeOnInput: boolean;
}>;

/**
 * Decodes a `SwapEvent` from its log data (the 8-byte discriminator, then the fields). Another program may log an
 * event of the same name: the caller reads only logs the CPMM program wrote.
 */
export function decodeCpmmSwap(data: Uint8Array): EventDecodeResult<CpmmSwap> {
  const refused = checkEvent(data, SWAP, 'SwapEvent', SIZE);
  if (refused) return { ok: false, error: refused };
  const baseInput = readBool(data[88] as number);
  const creatorFeeOnInput = readBool(data[169] as number);
  if (baseInput === undefined || creatorFeeOnInput === undefined)
    return eventFailure('malformed-data', 'a flag is not 0 or 1');
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (at: number) => v.getBigUint64(at, true);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  return {
    ok: true,
    event: {
      pool: key(8),
      inputVaultBefore: u64(40),
      outputVaultBefore: u64(48),
      inputAmount: u64(56),
      outputAmount: u64(64),
      inputTransferFee: u64(72),
      outputTransferFee: u64(80),
      baseInput,
      inputMint: key(89),
      outputMint: key(121),
      tradeFee: u64(153),
      creatorFee: u64(161),
      creatorFeeOnInput,
    },
  };
}
