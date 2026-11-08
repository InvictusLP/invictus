import { uniswap } from '@invictus/protocols';
import type { Address } from 'viem';
import { defineVariant } from '../../engine/define.ts';
import { feePpb, modifyLiquidity, swap } from '../singleton/handlers.ts';
import { shapesSwaps } from './hooks.ts';

const { v4, deployments } = uniswap;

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
    'PoolManager:Swap': swap,
    'PoolManager:ModifyLiquidity': modifyLiquidity,
  },
});
