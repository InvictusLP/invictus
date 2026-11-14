import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** The first 8 bytes of a `BinArray` account, from the program's IDL. */
const BIN_ARRAY = Uint8Array.of(92, 142, 92, 220, 5, 148, 70, 181);
/** Bins in one array. */
export const BINS_PER_ARRAY = 70;
const HEADER = 56;
const BIN_SIZE = 144;
const BIN_ARRAY_SIZE = HEADER + BINS_PER_ARRAY * BIN_SIZE;

/** One bin: the pool's reserves at this price, base units; `price` is Q64.64 as the program stored it. */
export type Bin = Readonly<{
  amountX: bigint;
  amountY: bigint;
  price: bigint;
  liquiditySupply: bigint;
  /** Limit orders resting in the bin, in the token of the side that fills them (see `limitOrderAskSide`). */
  openOrderAmount: bigint;
  processedOrderRemaining: bigint;
  limitOrderAskSide: boolean;
}>;

export type BinArray = Readonly<{
  /** The array's index: it holds bins `index * 70` to `index * 70 + 69`. */
  index: bigint;
  lbPair: string;
  bins: readonly Bin[];
}>;

export type BinArrayResult =
  | Readonly<{ ok: true; array: BinArray }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

const fail = (reason: AccountDecodeError['reason'], message: string): BinArrayResult => ({
  ok: false,
  error: { reason, message },
});

/** Decodes a `BinArray` of `program`; owner, discriminator and the exact length are checked, nothing is read in part. */
export function decodeBinArray(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): BinArrayResult {
  if (account.owner !== program) return fail('wrong-owner', 'account is not owned by the program');
  const { data } = account;
  if (data.length < 8 || BIN_ARRAY.some((byte, i) => data[i] !== byte))
    return fail('unknown-account', 'not a BinArray');
  if (data.length !== BIN_ARRAY_SIZE)
    return fail('malformed-data', `BinArray is ${BIN_ARRAY_SIZE} bytes, got ${data.length}`);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u128 = (at: number) => view.getBigUint64(at, true) | (view.getBigUint64(at + 8, true) << 64n);
  const bins = Array.from({ length: BINS_PER_ARRAY }, (_, i): Bin => {
    const at = HEADER + i * BIN_SIZE;
    return {
      amountX: view.getBigUint64(at, true),
      amountY: view.getBigUint64(at + 8, true),
      price: u128(at + 16),
      liquiditySupply: u128(at + 32),
      openOrderAmount: view.getBigUint64(at + 112, true),
      processedOrderRemaining: view.getBigUint64(at + 128, true),
      limitOrderAskSide: view.getUint8(at + 140) !== 0,
    };
  });
  return { ok: true, array: { index: view.getBigInt64(8, true), lbPair: base58(data.subarray(24, 56)), bins } };
}

/**
 * The indexes of the bin arrays a swap walks through, ascending: every array from the one holding bin `from` to the one
 * holding bin `to` (either order). An array holds `BINS_PER_ARRAY` bins from `index * 70`, so bin −1 is in array −1.
 */
export function crossedBinArrayIndexes(from: number, to: number): readonly number[] {
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new RangeError('Invalid bin');
  const first = Math.floor(Math.min(from, to) / BINS_PER_ARRAY);
  const last = Math.floor(Math.max(from, to) / BINS_PER_ARRAY);
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}
