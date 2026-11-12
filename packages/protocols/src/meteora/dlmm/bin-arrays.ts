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
      /** Index of every array the pool's own bitmap lists, ascending. */
      indexes: readonly number[];
      /** True when the extension lists arrays beyond that range; this package does not place them, so they are not in `indexes`. */
      beyond: boolean;
    }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

/**
 * The indexes of the pool's initialised bin arrays that its own bitmap lists (bit `i` is index `i - 512`; checked
 * against the arrays of a mainnet pool). The extension, absent until a pool needs it, is checked and read only to say
 * whether any array lies beyond: the layout of those rows is not verified, so such a pool is reported, never listed in
 * part.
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
  let beyond = false;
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
    beyond = data.subarray(40).some((byte) => byte !== 0);
  }
  return { ok: true, indexes, beyond };
}
