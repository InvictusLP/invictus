import { inRange } from '@invictus/protocols';
import type { Handler } from '../../engine/define.ts';

// Fees are hundredths of a basis point; the store keeps parts per billion. The top bit marks a dynamic fee.
const DYNAMIC_FEE = 0x800000;
export const feePpb = (fee: number): bigint | null => (fee & DYNAMIC_FEE ? null : BigInt(fee) * 1000n);

/** The `Swap` of a singleton pool manager, which reports the swapper's balance change. */
export const swap: Handler = ({ event, context }) => {
  const args = event.args as {
    sender: string;
    amount0: bigint;
    amount1: bigint;
    sqrtPriceX96: bigint;
    liquidity: bigint;
    tick: number;
    fee: number;
  };
  const pool = context.pools.get(event.pool);
  pool.sqrtPrice = args.sqrtPriceX96;
  pool.tick = args.tick;
  pool.liquidity = args.liquidity;
  context.events.swap({
    // The manager reports the swapper's balance change; a pool's point of view is the opposite.
    amount0: -args.amount0,
    amount1: -args.amount1,
    sqrtPrice: args.sqrtPriceX96,
    tick: args.tick,
    liquidity: args.liquidity,
    feePpb: feePpb(args.fee),
    sender: args.sender.toLowerCase(),
  });
};

/** The `ModifyLiquidity` of a singleton pool manager. */
export const modifyLiquidity: Handler = ({ event, context }) => {
  const args = event.args as { tickLower: number; tickUpper: number; liquidityDelta: bigint };
  const pool = context.pools.get(event.pool);
  context.events.liquidity(args);
  if (pool.tick === null || pool.liquidity === null) return;
  if (inRange(pool.tick, args.tickLower, args.tickUpper)) pool.liquidity += args.liquidityDelta;
};
