/** The three bit positions (of 2048) that `keccak256(item)` sets in a `logsBloom`. Pass the hash as 0x hex. */
export function bloomBits(keccakHex: string): readonly number[] {
  return [0, 2, 4].map((i) => Number.parseInt(keccakHex.slice(2 + 2 * i, 6 + 2 * i), 16) & 2047);
}

/** False means the block holds no log for the item: no false negatives, so it can be skipped without a call. */
export function bloomHas(bloom: string, bits: readonly number[]): boolean {
  return bits.every((bit) => {
    const byte = Number.parseInt(bloom.slice(2 + 2 * (255 - (bit >> 3)), 4 + 2 * (255 - (bit >> 3))), 16);
    return ((byte >> (bit & 7)) & 1) === 1;
  });
}
