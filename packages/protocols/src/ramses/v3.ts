import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/v3-factory.json' with { type: 'json' };
import pool from './abi/v3-pool.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.strictObject({
  token0: address,
  token1: address,
  fee: z.int().min(0).max(999_999),
  tickSpacing: z.int().positive(),
  pool: address,
});

/**
 * Ramses v3: Uniswap v3's tick math with its own pool ABI. `PoolCreated` carries the fee as an indexed topic and the
 * tick spacing in its data; `Mint` carries a position `index`; a pool's fee can be adjusted by the factory
 * (`FeeAdjustment`), so read the fee from the pool, not from `PoolCreated`.
 */
export const v3 = {
  name: 'v3',
  family: 'tick',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: (args: unknown) => poolCreated.parse(args) },
} as const;
