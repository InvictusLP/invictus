import type { Abi } from 'viem';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/v3-factory.json' with { type: 'json' };
import pool from './abi/v3-pool.json' with { type: 'json' };

export const v3 = {
  name: 'v3',
  family: 'tick',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
} as const;
