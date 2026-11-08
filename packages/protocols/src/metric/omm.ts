import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/factory.json' with { type: 'json' };
import pool from './abi/pool.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.object({
  poolAddress: address,
  token0: address,
  token1: address,
  poolIdx: z.bigint().nonnegative(),
  priceProvider: address,
});

/**
 * Metric's oracle-priced pool: a price provider gives bid, ask and reference, and liquidity sits in bins at a deviation
 * from the reference, so a pool's price moves with no swap. Traders pay no separate fee (spread, bin fee and notional
 * fee are in the quote). `PoolCreated` carries the pool's whole configuration; only what identifies the pool is read.
 */
export const omm = {
  name: 'omm',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The identifying arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: (args: unknown) => poolCreated.parse(args) },
} as const;
