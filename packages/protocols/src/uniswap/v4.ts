import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import poolManager from './abi/v4-pool-manager.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
/** A pool's currency: a token, or the chain's native asset, which v4 writes as `address(0)`. The only place it is mapped. */
type Currency = Readonly<{ kind: 'native' } | { kind: 'address'; value: string }>;
const currency = address.transform((value): Currency => {
  const lower = value.toLowerCase();
  return /^0x0{40}$/.test(lower) ? { kind: 'native' } : { kind: 'address', value: lower };
});
const initialize = z.strictObject({
  id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  currency0: currency,
  currency1: currency,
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
