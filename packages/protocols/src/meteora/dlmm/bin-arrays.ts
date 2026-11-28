import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';
import type { LbPair } from './pool.ts';

/** The first 8 bytes of a `BinArrayBitmapExtension` account, from the program's IDL. */
const EXTENSION = Uint8Array.of(80, 111, 124, 113, 55, 237, 18, 5);
/** Discriminator, pool key, then 12 rows of 8 words for each sign. */
const EXTENSION_SIZE = 8 + 32 + 2 * 12 * 64;

export type BinArrayIndexesResult =
  | Readonly<{
      ok: true;
      /** Index of every array the pool's own bitmap and its extension list, ascending. */
      indexes: readonly number[];
    }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

/** Arrays the pool's own bitmap holds: indexes −512 to 511. */
const BITMAP_ARRAYS = 512;
/** Rows of the extension for each sign, and the bytes of a row (eight words). */
const ROWS = 12;
const ROW_BYTES = 64;

/**
 * The indexes of the pool's initialised bin arrays, from its own bitmap (bit `i` is index `i - 512`) and from its
 * extension, absent until a pool needs it. The extension holds the arrays outside that range as the program lays them
 * out: 12 rows of 512 bits for the positive side, then 12 for the negative, each row as eight little-endian words; bit
 * `b` of positive row `r` is index `(r + 1) * 512 + b`, of negative row `r` index `-((r + 1) * 512 + b) - 1`. Checked
 * against the arrays of mainnet pools on both sides: every listed array exists at its derived address.
 */
export function binArrayIndexes(
  pair: LbPair,
  poolKey: string,
  extension: Readonly<{ owner: string; data: Uint8Array }> | null,
  program: string,
): BinArrayIndexesResult {
  const indexes: number[] = [];
  pair.binArrayBitmap.forEach((word, w) => {
    for (let bit = 0; word !== 0n; bit++, word >>= 1n) if ((word & 1n) === 1n) indexes.push(w * 64 + bit - 512);
  });
  if (extension !== null) {
    const { data } = extension;
    const fail = (reason: AccountDecodeError['reason'], message: string): BinArrayIndexesResult => ({
      ok: false,
      error: { reason, message },
    });
    if (extension.owner !== program) return fail('wrong-owner', 'extension is not owned by the program');
    if (data.length < 8 || EXTENSION.some((byte, i) => data[i] !== byte))
      return fail('unknown-account', 'not a BinArrayBitmapExtension');
    if (data.length !== EXTENSION_SIZE)
      return fail('malformed-data', `BinArrayBitmapExtension is ${EXTENSION_SIZE} bytes, got ${data.length}`);
    if (base58(data.subarray(8, 40)) !== poolKey) return fail('malformed-data', 'extension is of another pool');
    for (const positive of [true, false])
      for (let row = 0; row < ROWS; row++) {
        const start = 40 + (positive ? 0 : ROWS * ROW_BYTES) + row * ROW_BYTES;
        for (let bit = 0; bit < BITMAP_ARRAYS; bit++)
          if (((data[start + (bit >> 3)] as number) >> (bit & 7)) & 1) {
            const offset = (row + 1) * BITMAP_ARRAYS + bit;
            indexes.push(positive ? offset : -offset - 1);
          }
      }
  }
  return { ok: true, indexes: indexes.sort((a, b) => a - b) };
}
