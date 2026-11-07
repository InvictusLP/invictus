import { type Abi, getAddress, type Hex } from 'viem';
import { z } from 'zod';
import type { Currency } from '../currency.ts';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/infinity-cl-pool-manager.json' with { type: 'json' };
import { DYNAMIC_FEE_FLAG, type PoolKey, poolKeyId } from './pool-key.ts';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const word = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
/** Infinity writes the native asset as `address(0)`; this is the only place it is mapped. */
const toCurrency = (value: string): Currency => {
  const lower = value.toLowerCase();
  return /^0x0{40}$/.test(lower) ? { kind: 'native' } : { kind: 'address', value: lower };
};
/** The manager's own bounds: `int16` max and 1, and a fee of at most 100% unless it is the dynamic flag. */
const MAX_TICK_SPACING = 32_767;
const ONE_HUNDRED_PERCENT_FEE = 1_000_000;
const TICK_SPACING_SHIFT = 16n;
const TICK_SPACING_MASK = 0xffffffn;

const initialize = z.strictObject({
  id: word,
  currency0: address,
  currency1: address,
  hooks: address,
  fee: z.int().min(0).max(0xffffff),
  parameters: word,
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
      const key: PoolKey = {
        currency0: getAddress(parsed.currency0),
        currency1: getAddress(parsed.currency1),
        hooks: getAddress(parsed.hooks),
        poolManager: getAddress(manager),
        fee: parsed.fee,
        parameters: parsed.parameters as Hex,
      };
      if (BigInt(key.currency0) >= BigInt(key.currency1)) throw new RangeError('Pool currencies are not ascending');
      if (parsed.fee !== DYNAMIC_FEE_FLAG && parsed.fee > ONE_HUNDRED_PERCENT_FEE)
        throw new RangeError('Fee above 100%');
      if (poolKeyId(key) !== parsed.id.toLowerCase()) throw new RangeError('Pool id is not the hash of its key');
      return {
        ...parsed,
        currency0: toCurrency(parsed.currency0),
        currency1: toCurrency(parsed.currency1),
        key,
        tickSpacing: tickSpacingOf(key.parameters),
      };
    },
  },
} as const;
