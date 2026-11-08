import type { Hex } from 'viem';

const MASK_128 = (1n << 128n) - 1n;
const MASK_104 = (1n << 104n) - 1n;
const MASK_16 = (1n << 16n) - 1n;

const word = (value: Hex): bigint => {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new TypeError('A packed value is one 32-byte word');
  return BigInt(value);
};

const signed = (bits: bigint, width: bigint): bigint => (bits >= 1n << (width - 1n) ? bits - (1n << width) : bits);

/** Two unsigned 128-bit halves of one word (`Packed2Uint128`): `high` in the top 128 bits, `low` in the bottom. */
export function unpackUint128Pair(value: Hex): Readonly<{ high: bigint; low: bigint }> {
  const bits = word(value);
  return { high: bits >> 128n, low: bits & MASK_128 };
}

/** Two two's-complement 128-bit halves of one word (`Packed2Int128`), `high` on top. */
export function unpackInt128Pair(value: Hex): Readonly<{ high: bigint; low: bigint }> {
  const bits = word(value);
  return { high: signed(bits >> 128n, 128n), low: signed(bits & MASK_128, 128n) };
}

/**
 * A swap's mode and its resulting bin position (`PackedSwapDetails`), from the low bits: the position in the bin in
 * 104 bits, the signed bin index in 16 bits, and the exact-input flag in bit 120. Bits above that are not used, and a
 * word that sets them is not one the pool wrote.
 */
export function unpackSwapDetails(value: Hex): Readonly<{ posInBin: bigint; binIdx: number; exactInput: boolean }> {
  const bits = word(value);
  if (bits >> 121n !== 0n) throw new RangeError('Unused bits of the swap details are set');
  return {
    posInBin: bits & MASK_104,
    binIdx: Number(signed((bits >> 104n) & MASK_16, 16n)),
    exactInput: ((bits >> 120n) & 1n) === 1n,
  };
}
