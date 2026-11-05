import { inRange, uniswap } from '@invictus/protocols';
import type { Address } from 'viem';
import { defineVariant } from '../../engine/define.ts';
import { shapesSwaps } from './hooks.ts';

const { v4, deployments } = uniswap;

// Fees are hundredths of a basis point; the store keeps parts per billion. The top bit marks a dynamic fee.
const DYNAMIC_FEE = 0x800000;
const feePpb = (fee: number): bigint | null => (fee & DYNAMIC_FEE ? null : BigInt(fee) * 1000n);

export const v4Variant = defineVariant({
  name: 'v4',
  family: 'singleton',
  sources: {
    // The manager is its own factory: every pool is a key inside it, named by the `id` of the event.
    PoolManager: { role: 'factory', abi: v4.abi.poolManager, poolOf: (args) => String(args.id) },
  },
  deployments: deployments
    .filter((deployment) => deployment.variant === 'v4')
    .map((deployment) => ({ chain: deployment.chain, role: 'PoolManager', address: deployment.address })),
  handlers: {
    'PoolManager:Initialize': ({ event, context }) => {
      const args = v4.parse.initialize(event.args);
      const hooked = BigInt(args.hooks) !== 0n;
      const pool = context.pools.add(event.pool, {
        token0: args.currency0,
        token1: args.currency1,
        feePpb: feePpb(args.fee),
        tickSpacing: args.tickSpacing,
        ...(hooked && { hook: args.hooks.toLowerCase() }),
        extra: { hooks: args.hooks.toLowerCase(), shapesSwaps: shapesSwaps(args.hooks as Address) },
      });
      pool.sqrtPrice = args.sqrtPriceX96;
      pool.tick = args.tick;
      pool.liquidity = 0n;
    },
    'PoolManager:Swap': ({ event, context }) => {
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
    },
    'PoolManager:ModifyLiquidity': ({ event, context }) => {
      const args = event.args as { tickLower: number; tickUpper: number; liquidityDelta: bigint };
      const pool = context.pools.get(event.pool);
      context.events.liquidity(args);
      if (pool.tick === null || pool.liquidity === null) return;
      if (inRange(pool.tick, args.tickLower, args.tickUpper)) pool.liquidity += args.liquidityDelta;
    },
  },
});
