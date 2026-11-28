import { binPriceX128, ramses, unpackAmounts } from '@invictus/protocols';
import { defineVariant, factory } from '../../engine/define.ts';

const { dlmm, deployments } = ramses;

type Packed = `0x${string}`;

/**
 * Ramses DLMM on Robinhood: a Liquidity Book pair is announced by its factory's `LBPairCreated`, and each bin a swap
 * walks emits its own `Swap` with that bin's id. A pair is followed only when its creation was seen: the source that
 * would verify older pairs by the factory's registry is not read here, so a pair created before the first indexed block
 * is not followed: its swaps are counted as skipped and emit no swap.
 *
 * The event's input amount is what the bin kept after the protocol share, so the pair's balance change adds the
 * protocol share (charged on the input side) back: the sum is what the trader paid in.
 */
export const dlmmVariant = defineVariant({
  name: 'dlmm',
  family: 'bin',
  sources: {
    Factory: { role: 'factory', abi: dlmm.abi.factory },
    Pair: {
      role: 'pool',
      abi: dlmm.abi.pair,
      address: factory({ source: 'Factory', event: 'LBPairCreated', parameter: 'LBPair' }),
    },
  },
  deployments: deployments
    .filter((deployment) => deployment.variant === 'dlmm')
    .map((deployment) => ({ chain: deployment.chain, role: 'Factory', address: deployment.address })),
  handlers: {
    'Factory:LBPairCreated': ({ event, context }) => {
      const args = dlmm.parse.pairCreated(event.args);
      context.pools.add(args.LBPair.toLowerCase(), {
        token0: { kind: 'address', value: args.tokenX.toLowerCase() },
        token1: { kind: 'address', value: args.tokenY.toLowerCase() },
        // The fee follows the pair's volatility, so it is not one number.
        feePpb: null,
        tickSpacing: null,
        binStep: Number(args.binStep),
      });
    },
    'Pair:Swap': ({ event, context }) => {
      const args = event.args as {
        sender: string;
        id: number;
        amountsIn: Packed;
        amountsOut: Packed;
        protocolFees: Packed;
      };
      const pool = context.pools.get(event.pool);
      if (pool.binStep === null) {
        context.events.skipSwap();
        return;
      }
      const paid = unpackAmounts(args.amountsIn);
      const shared = unpackAmounts(args.protocolFees);
      const out = unpackAmounts(args.amountsOut);
      pool.activeBinId = args.id;
      context.events.swap({
        amount0: paid.amount0 + shared.amount0 - out.amount0,
        amount1: paid.amount1 + shared.amount1 - out.amount1,
        activeBinId: args.id,
        priceX128: binPriceX128(args.id, pool.binStep),
        feePpb: null,
        sender: args.sender.toLowerCase(),
      });
    },
  },
});
