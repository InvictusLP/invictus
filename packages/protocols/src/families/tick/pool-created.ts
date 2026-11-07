import { z } from 'zod';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const poolCreated = z.strictObject({
  token0: address,
  token1: address,
  fee: z.int().min(0).max(999_999),
  tickSpacing: z.int().positive(),
  pool: address,
});

/** The arguments of a tick factory's `PoolCreated`, checked once; anything else is a defect and throws. */
export const parsePoolCreated = (args: unknown) => poolCreated.parse(args);
