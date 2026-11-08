import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/factory.json' with { type: 'json' };
import pool from './abi/pool.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.looseObject({
  poolAddress: address,
  token0: address,
  token1: address,
  poolIdx: z.bigint().nonnegative(),
  factory: address,
  admin: address,
  priceProvider: address,
  extensions: z.array(address),
});

/**
 * Metric's oracle-priced pool. Liquidity sits in bins at a deviation from a reference price that a price provider
 * contract supplies, so the pool's price moves with no swap and depth is not a tick or a reserve. A swap emits one
 * `BinSwapped` per bin it crosses and a closing `Swap`; amounts travel in packed words (`./packed.ts`) in scaled units.
 * Event decoding only: the price and fee math are not here yet.
 */
export const omm = {
  name: 'omm',
  family: 'oracle-bin',
  abi: { factory: factory as Abi, pool: pool as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pool: createEvmDecoder(pool as Abi) },
  /** The fields of `PoolCreated` a registry needs, checked once; anything else is a defect and throws. */
  parse: { poolCreated: (args: unknown) => poolCreated.parse(args) },
} as const;
