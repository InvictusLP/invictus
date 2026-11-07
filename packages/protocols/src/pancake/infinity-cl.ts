import type { Abi, Hex } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/infinity-cl-pool-manager.json' with { type: 'json' };
import { currencyOf, initializeShape, keyOfInitialize } from './pool-key.ts';

/** The manager's own bounds: `int16` max and 1, and a fee of at most 100% (parts per million) unless it is the dynamic flag. */
const MAX_TICK_SPACING = 32_767;
const ONE_HUNDRED_PERCENT_FEE = 1_000_000;
const TICK_SPACING_SHIFT = 16n;
const TICK_SPACING_MASK = 0xffffffn;

const initialize = z.strictObject({
  ...initializeShape,
  sqrtPriceX96: z.bigint().positive(),
  tick: z.int(),
});

/** `parameters` of a CL pool: callbacks in bits 0..15, tick spacing in bits 16..39, nothing above. */
export function tickSpacingOf(parameters: Hex): number {
  const bits = BigInt(parameters);
  if (bits >> 40n !== 0n) throw new RangeError('Unused bits of the pool parameters are set');
  const spacing = Number((bits >> TICK_SPACING_SHIFT) & TICK_SPACING_MASK);
  if (spacing < 1 || spacing > MAX_TICK_SPACING) throw new RangeError('Tick spacing out of range');
  return spacing;
}

export const infinityCl = {
  name: 'infinity-cl',
  family: 'singleton',
  abi: { poolManager: poolManager as Abi },
  decode: { poolManager: createEvmDecoder(poolManager as Abi) },
  /**
   * The arguments of `Initialize` of the pool manager at `manager`, checked once; anything else is a defect and throws.
   * The id must be the hash of the key the event describes, with the manager that emitted it, and the currencies
   * ascending, as the manager requires.
   */
  parse: {
    initialize: (args: unknown, manager: string) => {
      const parsed = initialize.parse(args);
      const key = keyOfInitialize(parsed, manager, ONE_HUNDRED_PERCENT_FEE);
      return {
        ...parsed,
        currency0: currencyOf(parsed.currency0),
        currency1: currencyOf(parsed.currency1),
        key,
        tickSpacing: tickSpacingOf(key.parameters),
      };
    },
  },
} as const;
