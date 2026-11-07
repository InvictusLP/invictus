import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/v2-factory.json' with { type: 'json' };
import pool from './abi/v2-pool.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.strictObject({
  token0: address,
  token1: address,
  stable: z.boolean(),
  pool: address,
  unnamed4: z.bigint().nonnegative(),
});

/**
 * Aerodrome v2: a Solidly pool, either stable (x³y + xy³ = k) or volatile (constant product), whose fee the factory
 * sets per pool in basis points. Each pool is a clone of one implementation; its events are `Swap` and `Sync` as in
 * Uniswap v2. Its quote is `solidlyAmountOut`.
 */
export const v2 = {
  name: 'v2',
  family: 'product',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: (args: unknown) => poolCreated.parse(args) },
} as const;
