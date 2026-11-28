import { metric } from '@invictus/protocols';
import { defineVariant, factory } from '../../engine/define.ts';

const { omm, deployments, unpackInt128Pair } = metric;

const Q128 = 1n << 128n;
const word = (value: bigint): `0x${string}` => `0x${value.toString(16).padStart(64, '0')}`;

/**
 * Metric's oracle-priced pool: the factory's `PoolCreated` announces a pool and its `Swap` is one terminal event per
 * swap, whatever number of bins it crossed. Nothing in the event is the pool's price (a price provider sets it between
 * swaps), so a swap stores what it paid and received and its execution price from those amounts, floored. A swap
 * whose two amounts are not one paid and one received has no execution price: it is skipped and counted.
 *
 * The fee is not one number (a spread, a bin fee and a notional fee are in the amounts), so it is stored as unknown.
 */
export const ommVariant = defineVariant({
  name: 'omm',
  family: 'oracle',
  sources: {
    Factory: { role: 'factory', abi: omm.abi.factory },
    Pool: {
      role: 'pool',
      abi: omm.abi.pool,
      address: factory({ source: 'Factory', event: 'PoolCreated', parameter: 'poolAddress' }),
    },
  },
  deployments: deployments.map((deployment) => ({
    chain: deployment.chain,
    role: 'Factory',
    address: deployment.address,
  })),
  handlers: {
    'Factory:PoolCreated': ({ event, context }) => {
      const args = omm.parse.poolCreated(event.args);
      context.pools.add(args.poolAddress.toLowerCase(), {
        token0: { kind: 'address', value: args.token0.toLowerCase() },
        token1: { kind: 'address', value: args.token1.toLowerCase() },
        feePpb: null,
        tickSpacing: null,
      });
    },
    'Pool:Swap': ({ event, context }) => {
      const args = event.args as { sender: string; amountDeltas: bigint };
      context.pools.get(event.pool);
      const { high: amount0, low: amount1 } = unpackInt128Pair(word(args.amountDeltas));
      // The pool gains one token and pays out the other; anything else has no execution price.
      if (amount0 === 0n || amount1 === 0n || amount0 > 0n === amount1 > 0n) {
        context.events.skipSwap();
        return;
      }
      const paid0 = amount0 < 0n ? -amount0 : amount0;
      const paid1 = amount1 < 0n ? -amount1 : amount1;
      context.events.swap({
        amount0,
        amount1,
        executionPriceX128: (paid1 * Q128) / paid0,
        feePpb: null,
        sender: args.sender.toLowerCase(),
      });
    },
  },
});
