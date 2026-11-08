import { binPriceX128, pancake } from '@invictus/protocols';
import { defineVariant } from '../../engine/define.ts';
import { feePpb } from '../singleton/handlers.ts';

const { infinityBin, deployments, reviewHook } = pancake;

/** No hook is reviewed yet, so a pool with a hook is not read: its callbacks can move a swap's amounts and set its fee. */
const REVIEWED_HOOKS: ReadonlySet<string> = new Set();

export const infinityBinVariant = defineVariant({
  name: 'infinity-bin',
  family: 'bin',
  sources: {
    // The manager is its own factory: every pool is a key inside it, named by the `id` of the event.
    PoolManager: { role: 'factory', abi: infinityBin.abi.poolManager, poolOf: (args) => String(args.id) },
  },
  deployments: deployments
    .filter((deployment) => deployment.variant === 'infinity-bin')
    .map((deployment) => ({ chain: deployment.chain, role: 'PoolManager', address: deployment.address })),
  handlers: {
    'PoolManager:Initialize': ({ event, context }) => {
      // The pool is keyed `<manager>:<id>`; the id is checked against the key with the manager that emitted it.
      const manager = event.pool.slice(0, event.pool.indexOf(':'));
      const args = infinityBin.parse.initialize(event.args, manager);
      if (!reviewHook(args.key, REVIEWED_HOOKS).ok) return;
      const pool = context.pools.add(event.pool, {
        token0: args.currency0,
        token1: args.currency1,
        feePpb: feePpb(args.fee),
        tickSpacing: null,
        binStep: args.binStep,
      });
      pool.activeBinId = args.activeId;
    },
    'PoolManager:Swap': ({ event, context }) => {
      const args = event.args as { sender: string; amount0: bigint; amount1: bigint; activeId: number; fee: number };
      const pool = context.pools.get(event.pool);
      if (pool.binStep === null) {
        context.events.skipSwap();
        return;
      }
      pool.activeBinId = args.activeId;
      context.events.swap({
        // The manager reports the swapper's balance change; a pool's point of view is the opposite.
        amount0: -args.amount0,
        amount1: -args.amount1,
        activeBinId: args.activeId,
        priceX128: binPriceX128(args.activeId, pool.binStep),
        feePpb: feePpb(args.fee),
        sender: args.sender.toLowerCase(),
      });
    },
  },
});
