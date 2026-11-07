import type { Abi } from 'viem';
import { createEvmDecoder } from '../decode/evm.ts';
import { parsePoolCreated } from '../families/tick/pool-created.ts';
import factory from './abi/v3-factory.json' with { type: 'json' };
import pool from './abi/v3-pool.json' with { type: 'json' };

/**
 * PancakeSwap v3: Uniswap v3's tick math and factory, with its own pool. Its `Swap` also carries the protocol fees the
 * swap set aside, and `slot0` holds the protocol fee in a `uint32`.
 */
export const v3 = {
  name: 'v3',
  family: 'tick',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: parsePoolCreated },
} as const;
