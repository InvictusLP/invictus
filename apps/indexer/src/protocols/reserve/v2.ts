import type { ChainId } from '@invictus/core';
import { type Abi, decodeFunctionResult, encodeFunctionData, type Hex } from 'viem';
import { type ChainRead, defineVariant, factory, type Handler, type Source } from '../../engine/define.ts';

/** What the shared constant-product variant needs of a protocol: its ABIs, its creation event and its factories. */
export type ReserveV2Protocol = Readonly<{
  /** The variant's name in the deployments. */
  variant: string;
  abi: { factory: Abi; pool: Abi };
  /** The factory's creation event: `PairCreated` (Uniswap v2 and its forks) or `PoolCreated` (Aerodrome). */
  created: Readonly<{
    event: string /** The event argument that names the new pool. */;
    parameter: string;
    parse: (args: unknown) => { token0: string; token1: string; pool: string; stable?: boolean };
  }>;
  acceptCreated?: Source['acceptCreated'];
  deployments: readonly Readonly<{ chain: ChainId; variant: string; role: string; address: string }>[];
  /** The one fee every pair of the protocol charges, in parts per billion; absent when it differs per pair. */
  feePpb?: bigint;
}>;

const call = (target: string, abi: Abi, functionName: string, args: unknown[] = []) => ({
  target: target as Hex,
  callData: encodeFunctionData({ abi, functionName, args } as never),
});
const read = (abi: Abi, functionName: string, data: Hex): unknown =>
  decodeFunctionResult({ abi, functionName, data } as never);

/**
 * A pool is ours when it names one of our factories and that factory lists it (`isPool`). A lookalike can claim any
 * `factory()` but cannot make the factory list it. A call that reverts or does not decode is not a pool. Two rounds of
 * calls however many addresses.
 */
const verifier =
  (pool: Abi, factoryAbi: Abi) =>
  async (addresses: readonly string[], chain: ChainRead, factories: readonly string[]) => {
    const curveCheck = pool.some((item) => item.type === 'function' && item.name === 'stable');
    const first = await chain([
      ...addresses.map((address) => call(address, pool, 'factory')),
      ...(curveCheck ? addresses.map((address) => call(address, pool, 'stable')) : []),
    ]);
    const owners = addresses.map((_, i) => {
      const answer = first[i];
      if (answer === undefined || !answer.ok) return undefined;
      try {
        if (curveCheck) {
          const curve = first[addresses.length + i];
          if (!curve?.ok || read(pool, 'stable', curve.data) !== false) return undefined;
        }
        const owner = (read(pool, 'factory', answer.data) as string).toLowerCase();
        return factories.includes(owner) ? owner : undefined;
      } catch {
        return undefined;
      }
    });
    const listing = addresses.flatMap((address, i) => {
      const owner = owners[i];
      return owner === undefined ? [] : [call(owner, factoryAbi, 'isPool', [address])];
    });
    const second = listing.length === 0 ? [] : await chain(listing);
    let next = 0;
    return owners.map((owner): 'ours' | 'foreign' => {
      if (owner === undefined) return 'foreign';
      const answer = second[next++];
      if (answer === undefined || !answer.ok) return 'foreign';
      try {
        return read(factoryAbi, 'isPool', answer.data) === true ? 'ours' : 'foreign';
      } catch {
        return 'foreign';
      }
    });
  };

const hasIsPool = (abi: Abi): boolean => abi.some((item) => item.type === 'function' && item.name === 'isPool');

const onSync: Handler = ({ event, context }) => {
  const args = event.args as { reserve0: bigint; reserve1: bigint };
  const pool = context.pools.get(event.pool);
  pool.reserve0 = args.reserve0;
  pool.reserve1 = args.reserve1;
  context.events.reserves(args);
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
  const [amount0, amount1] = [args.amount0In - args.amount0Out, args.amount1In - args.amount1Out];
  const [paid0, paid1] = [amount0 < 0n ? -amount0 : amount0, amount1 < 0n ? -amount1 : amount1];
  context.events.swap({
    amount0,
    amount1,
    reserve0: pool.reserve0,
    reserve1: pool.reserve1,
    // The stable curve's price is what the swap paid, token1 per token0 in base units (128.128, floored).
    ...(pool.extra.curve === 'stable' && paid0 > 0n && paid1 > 0n && { executionPriceX128: (paid1 << 128n) / paid0 }),
    feePpb: pool.feePpb,
    sender: args.sender.toLowerCase(),
  });
};

/**
 * The variant of a protocol whose pools are Uniswap v2 pairs: `Sync` is the truth of the reserves and `Swap` follows the
 * `Sync` of its own transaction, so a swap is priced by the reserves it left. The fee is the pool's own (it can differ
 * per pool and change), so a pool registers with an unknown fee.
 *
 * A factory whose sourced ABI has `isPool` verifies the pools it did not announce (created before the indexer's first
 * block); one without it follows only the pools it announced, because the function that would prove a lookalike false
 * is not in a sourced ABI, and failing closed costs only the older pools.
 */
export const reserveV2Variant = ({ variant, abi, created, deployments, feePpb, acceptCreated }: ReserveV2Protocol) => {
  const onCreated: Handler = ({ event, context }) => {
    const args = created.parse(event.args);
    context.pools.add(args.pool.toLowerCase(), {
      token0: { kind: 'address', value: args.token0.toLowerCase() },
      token1: { kind: 'address', value: args.token1.toLowerCase() },
      feePpb: feePpb ?? null,
      tickSpacing: null,
      // A stable pool is announced with its curve: its price is its swaps', not its reserves' ratio.
      ...(args.stable === true && { extra: { curve: 'stable' } }),
    });
  };
  return defineVariant({
    name: variant,
    family: 'reserve',
    sources: {
      Factory: { role: 'factory', abi: abi.factory },
      Pool: {
        role: 'pool',
        ...(acceptCreated && { acceptCreated }),
        abi: abi.pool,
        address: factory({ source: 'Factory', event: created.event, parameter: created.parameter }),
        ...(hasIsPool(abi.factory) && { verify: verifier(abi.pool, abi.factory) }),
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
