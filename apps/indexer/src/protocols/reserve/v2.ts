import type { ChainId } from '@invictus/core';
import type { Abi } from 'viem';
import { defineVariant, factory, type Handler } from '../../engine/define.ts';

/** What the shared constant-product variant needs of a protocol: its ABIs, its creation event and its factories. */
export type ReserveV2Protocol = Readonly<{
  /** The variant's name in the deployments. */
  variant: string;
  abi: { factory: Abi; pool: Abi };
  /** The factory's creation event: `PairCreated` (Uniswap v2 and its forks) or `PoolCreated` (Aerodrome). */
  created: Readonly<{
    event: string /** The event argument that names the new pool. */;
    parameter: string;
    parse: (args: unknown) => { token0: string; token1: string; pool: string };
  }>;
  deployments: readonly Readonly<{ chain: ChainId; variant: string; role: string; address: string }>[];
}>;

const onSync: Handler = ({ event, context }) => {
  const args = event.args as { reserve0: bigint; reserve1: bigint };
  const pool = context.pools.get(event.pool);
  pool.reserve0 = args.reserve0;
  pool.reserve1 = args.reserve1;
};

const onSwap: Handler = ({ event, context }) => {
  const args = event.args as {
    sender: string;
    amount0In: bigint;
    amount1In: bigint;
    amount0Out: bigint;
    amount1Out: bigint;
  };
  const pool = context.pools.get(event.pool);
  // A pair emits its `Sync` before its `Swap`, so a swap without reserves is a log this indexer cannot price.
  if (pool.reserve0 === null || pool.reserve1 === null)
    throw new Error(`swap of pool ${event.pool} came before any Sync`);
  context.events.swap({
    amount0: args.amount0In - args.amount0Out,
    amount1: args.amount1In - args.amount1Out,
    reserve0: pool.reserve0,
    reserve1: pool.reserve1,
    feePpb: pool.feePpb,
    sender: args.sender.toLowerCase(),
  });
};

/**
 * The variant of a protocol whose pools are Uniswap v2 pairs: `Sync` is the truth of the reserves and `Swap` follows the
 * `Sync` of its own transaction, so a swap is priced by the reserves it left. The fee is the pool's own (it can differ
 * per pool and change), so a pool registers with an unknown fee.
 *
 * A pool is followed only when its factory announced it: an emitter nobody announced is not asked about, because the
 * factory functions that would prove a lookalike false are not in a sourced ABI for every protocol, and failing closed
 * costs only the pools created before the indexer's first block.
 */
export const reserveV2Variant = ({ variant, abi, created, deployments }: ReserveV2Protocol) => {
  const onCreated: Handler = ({ event, context }) => {
    const args = created.parse(event.args);
    context.pools.add(args.pool.toLowerCase(), {
      token0: { kind: 'address', value: args.token0.toLowerCase() },
      token1: { kind: 'address', value: args.token1.toLowerCase() },
      feePpb: null,
      tickSpacing: null,
    });
  };
  return defineVariant({
    name: variant,
    family: 'reserve',
    sources: {
      Factory: { role: 'factory', abi: abi.factory },
      Pool: {
        role: 'pool',
        abi: abi.pool,
        address: factory({ source: 'Factory', event: created.event, parameter: created.parameter }),
      },
    },
    deployments: deployments
      .filter((deployment) => deployment.variant === variant && deployment.role === 'factory')
      .map((deployment) => ({ chain: deployment.chain, role: 'Factory', address: deployment.address })),
    handlers: {
      [`Factory:${created.event}`]: onCreated,
      'Pool:Sync': onSync,
      'Pool:Swap': onSwap,
    },
  });
};
