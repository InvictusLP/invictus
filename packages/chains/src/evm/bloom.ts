const BLOOM = /^0x[0-9a-f]{512}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;

/** The three bit positions (of 2048) that `keccak256(item)` sets in a `logsBloom`. Pass the hash as 0x hex. */
export function bloomBits(keccakHex: string): readonly number[] {
  if (!HASH.test(keccakHex)) throw new TypeError('bloomBits: not a 32-byte hex hash');
  return [0, 2, 4].map((i) => Number.parseInt(keccakHex.slice(2 + 2 * i, 6 + 2 * i), 16) & 2047);
}

/**
 * False means the block holds no log for the item: no false negatives, so it can be skipped without a call. A bloom
 * that is not 256 bytes of hex throws, because treating it as empty would skip blocks that hold logs.
 */
export function bloomHas(bloom: string, bits: readonly number[]): boolean {
  if (!BLOOM.test(bloom)) throw new TypeError('bloomHas: not a 256-byte hex bloom');
  return bits.every((bit) => {
    const at = 2 + 2 * (255 - (bit >> 3));
    return ((Number.parseInt(bloom.slice(at, at + 2), 16) >> (bit & 7)) & 1) === 1;
  });
}
