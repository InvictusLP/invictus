import { pancake } from '@invictus/protocols';
import { defineVariant } from '../../engine/define.ts';
import { feePpb, modifyLiquidity, swap } from '../singleton/handlers.ts';

const { infinityCl, deployments, reviewHook } = pancake;

/** No hook is reviewed yet, so a pool with a hook is not read: its callbacks can move a swap's amounts and set its fee. */
const REVIEWED_HOOKS: ReadonlySet<string> = new Set();

export const infinityClVariant = defineVariant({
  name: 'infinity-cl',
  family: 'singleton',
  sources: {
    // The manager is its own factory: every pool is a key inside it, named by the `id` of the event.
    PoolManager: { role: 'factory', abi: infinityCl.abi.poolManager, poolOf: (args) => String(args.id) },
  },
  deployments: deployments
    .filter((deployment) => deployment.variant === 'infinity-cl')
    .map((deployment) => ({ chain: deployment.chain, role: 'PoolManager', address: deployment.address })),
  handlers: {
    'PoolManager:Initialize': ({ event, context }) => {
      // The pool is keyed `<manager>:<id>`; the id is checked against the key with the manager that emitted it.
      const manager = event.pool.slice(0, event.pool.indexOf(':'));
      const args = infinityCl.parse.initialize(event.args, manager);
      if (!reviewHook(args.key, REVIEWED_HOOKS).ok) return;
      const pool = context.pools.add(event.pool, {
        token0: args.currency0,
        token1: args.currency1,
        feePpb: feePpb(args.fee),
        tickSpacing: args.tickSpacing,
      });
      pool.sqrtPrice = args.sqrtPriceX96;
      pool.tick = args.tick;
      pool.liquidity = 0n;
    },
    'PoolManager:Swap': swap,
    'PoolManager:ModifyLiquidity': modifyLiquidity,
  },
});
