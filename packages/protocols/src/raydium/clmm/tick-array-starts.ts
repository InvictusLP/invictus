import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';
import type { ClmmPool } from './pool.ts';
import { TICKS_PER_ARRAY } from './tick-array.ts';

/** `sha256("account:TickArrayBitmapExtension")[..8]` of the CLMM program. */
const EXTENSION = Uint8Array.of(0x3c, 0x96, 0x24, 0xdb, 0x61, 0x80, 0x8b, 0x99);
const EXTENSION_SIZE = 1832;
/** Arrays one bitmap row (512 bits) covers; the pool's own bitmap is two rows, the extension 14 more each side. */
const ROW = 512;
const ROWS = 14;
const ROW_BYTES = 64;
const FIRST_ROW_AT = 40;

export type TickArrayStartsResult =
  | Readonly<{ ok: true; starts: readonly number[] }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

/**
 * The start index of every initialised tick array of the pool, ascending: the set bits of the pool's own bitmap (bit `i`
 * is the array at `(i - 512) * 60 * tickSpacing`) and of the extension account for the arrays beyond it (positive rows
 * hold the arrays from index 512 up, negative rows those from index -513 down with the highest bit nearest the default
 * range). The extension is read in full: a pool is never listed from its own bitmap alone.
 */
export function tickArrayStarts(
  pool: ClmmPool,
  poolKey: string,
  extension: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): TickArrayStartsResult {
  const fail = (reason: AccountDecodeError['reason'], message: string): TickArrayStartsResult => ({
    ok: false,
    error: { reason, message },
  });
  const { data } = extension;
  if (extension.owner !== program) return fail('wrong-owner', 'extension is not owned by the program');
  if (data.length < 8 || EXTENSION.some((byte, i) => data[i] !== byte))
    return fail('unknown-account', 'not a TickArrayBitmapExtension');
  if (data.length !== EXTENSION_SIZE)
    return fail('malformed-data', `TickArrayBitmapExtension is ${EXTENSION_SIZE} bytes, got ${data.length}`);
  if (base58(data.subarray(8, 40)) !== poolKey) return fail('malformed-data', 'extension is of another pool');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const span = TICKS_PER_ARRAY * pool.tickSpacing;
  const starts: number[] = [];
  const bits = (word: bigint, from: number, at: (bit: number) => void) => {
    for (let bit = 0; word !== 0n; bit++, word >>= 1n) if ((word & 1n) === 1n) at(from + bit);
  };
  pool.tickArrayBitmap.forEach((word, i) => {
    bits(word, i * 64, (bit) => starts.push((bit - ROW) * span));
  });
  for (let row = 0; row < ROWS; row++) {
    for (let w = 0; w < ROW_BYTES / 8; w++) {
      const word = (at: number) => view.getBigUint64(at + w * 8, true);
      bits(word(FIRST_ROW_AT + row * ROW_BYTES), w * 64, (bit) => starts.push((ROW * (row + 1) + bit) * span));
      bits(word(FIRST_ROW_AT + (ROWS + row) * ROW_BYTES), w * 64, (bit) =>
        starts.push(-(ROW * (row + 1) + (ROW - 1 - bit) + 1) * span),
      );
    }
  }
  return { ok: true, starts: starts.sort((a, b) => a - b) };
}
