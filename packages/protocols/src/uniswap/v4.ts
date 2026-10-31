import type { Abi } from 'viem';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/v4-pool-manager.json' with { type: 'json' };

export const v4 = {
  name: 'v4',
  family: 'singleton',
  abi: { poolManager: poolManager as Abi },
  decode: { poolManager: createEvmDecoder(poolManager as Abi) },
} as const;
