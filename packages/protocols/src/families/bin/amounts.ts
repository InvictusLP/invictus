import type { Hex } from 'viem';

const WORD_128 = (1n << 128n) - 1n;

/** A packed amount word of a bin pool: the first token's amount in the low 128 bits, the second token's above. */
export function unpackAmounts(word: Hex): Readonly<{ amount0: bigint; amount1: bigint }> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(word)) throw new TypeError('A packed amount is one 32-byte word');
  const bits = BigInt(word);
  return { amount0: bits & WORD_128, amount1: bits >> 128n };
}
