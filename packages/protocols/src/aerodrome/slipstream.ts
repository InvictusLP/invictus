import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/slipstream-factory.json' with { type: 'json' };
import pool from './abi/slipstream-pool.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.strictObject({
  token0: address,
  token1: address,
  tickSpacing: z.int().positive(),
  pool: address,
});

/**
 * Aerodrome Slipstream: Uniswap v3's tick math, but a pool is named by its tick spacing and has no fee in its
 * `PoolCreated`: the fee is read from the pool (`fee()`), where a swap fee module may change it. Its `Swap` carries
 * the pool's balance changes as Uniswap v3's does.
 */
export const slipstream = {
  name: 'slipstream',
  family: 'tick',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: (args: unknown) => poolCreated.parse(args) },
} as const;
