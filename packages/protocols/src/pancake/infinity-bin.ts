import type { Abi, Hex } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/infinity-bin-pool-manager.json' with { type: 'json' };
import { currencyOf, initializeShape, keyOfInitialize } from './pool-key.ts';

/** A bin pool's fee is at most 10% (parts per million) unless it is the dynamic flag; the manager's own bound. */
const TEN_PERCENT_FEE = 100_000;
const BIN_STEP_SHIFT = 16n;
const WORD_128 = (1n << 128n) - 1n;

const initialize = z.strictObject({
  ...initializeShape,
  activeId: z.int().min(0).max(0xffffff),
});

/**
 * `parameters` of a bin pool: callbacks in bits 0..15, the bin step in bits 16..31, nothing above. The manager's
 * highest accepted step is a setting of the manager that can change, so any step an emitted `Initialize` carries
 * (at least 1) is read as it is.
 */
export function binStepOf(parameters: Hex): number {
  const bits = BigInt(parameters);
  if (bits >> 32n !== 0n) throw new RangeError('Unused bits of the pool parameters are set');
  const step = Number(bits >> BIN_STEP_SHIFT);
  if (step < 1) throw new RangeError('Bin step out of range');
  return step;
}

/** A packed amount word of `Mint` and `Burn`: the first amount (currency0) in the low 128 bits, the second above. */
export function unpackAmounts(word: Hex): Readonly<{ amount0: bigint; amount1: bigint }> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(word)) throw new TypeError('A packed amount is one 32-byte word');
  const bits = BigInt(word);
  return { amount0: bits & WORD_128, amount1: bits >> 128n };
}

export const infinityBin = {
  name: 'infinity-bin',
  family: 'bin',
  abi: { poolManager: poolManager as Abi },
  decode: { poolManager: createEvmDecoder(poolManager as Abi) },
  /**
   * The arguments of `Initialize` of the pool manager at `manager`, checked once; anything else is a defect and throws.
   * The id must be the hash of the key the event describes, with the manager that emitted it.
   */
  parse: {
    initialize: (args: unknown, manager: string) => {
      const parsed = initialize.parse(args);
      const key = keyOfInitialize(parsed, manager, TEN_PERCENT_FEE);
      return {
        ...parsed,
        currency0: currencyOf(parsed.currency0),
        currency1: currencyOf(parsed.currency1),
        key,
        binStep: binStepOf(key.parameters),
      };
    },
  },
} as const;
