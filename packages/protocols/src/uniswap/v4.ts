import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/v4-pool-manager.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const initialize = z.strictObject({
  id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  currency0: address,
  currency1: address,
  fee: z.int().min(0).max(0xffffff),
  tickSpacing: z.int().positive(),
  hooks: address,
  sqrtPriceX96: z.bigint().positive(),
  tick: z.int(),
});

export const v4 = {
  name: 'v4',
  family: 'singleton',
  abi: { poolManager: poolManager as Abi },
  decode: { poolManager: createEvmDecoder(poolManager as Abi) },
  /** The arguments of `Initialize`, checked once; anything else is a defect and throws. */
  parse: { initialize: (args: unknown) => initialize.parse(args) },
} as const;
