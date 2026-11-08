import type { ChainId } from '@invictus/core';
import { inRange } from '@invictus/protocols';
import { type Abi, decodeFunctionResult, encodeFunctionData, type Hex } from 'viem';
import { type ChainRead, type Context, defineVariant, factory } from '../../engine/define.ts';

/** What the shared v3 variant needs of a protocol: its ABIs, its `PoolCreated` parser and its factories. */
export type TickV3Protocol = Readonly<{
  /** The variant's name in the deployments. */
  variant: string;
  /** What names a pool beside its two tokens: its fee (Uniswap, Pancake) or its tick spacing (Slipstream). */
  poolKey: 'fee' | 'tickSpacing';
  abi: { factory: Abi; pool: Abi };
  parse: {
    poolCreated: (args: unknown) => { token0: string; token1: string; fee?: number; tickSpacing: number; pool: string };
  };
  deployments: readonly Readonly<{ chain: ChainId; variant: string; role: string; address: string }>[];
}>;

// Fees are hundredths of a basis point; the store keeps parts per billion.
const feePpb = (fee: number | bigint): bigint => BigInt(fee) * 1000n;

const call = (target: string, abi: Abi, functionName: string, args: unknown[] = []) => ({
  target: target as Hex,
  callData: encodeFunctionData({ abi, functionName, args } as never),
});
const read = (abi: Abi, functionName: string, data: Hex): unknown =>
  decodeFunctionResult({ abi, functionName, data } as never);

/**
 * A pool is ours when it names one of our factories and that factory names it back for its tokens and fee. The
 * second step is what a lookalike cannot fake: it can claim any `factory()`, but cannot make the factory list it.
 * A call that reverts or does not decode is a contract that is not a pool.
 */
const verifier =
  (pool: Abi, factoryAbi: Abi, key: 'fee' | 'tickSpacing') =>
  async (addresses: readonly string[], chain: ChainRead, factories: readonly string[]) => {
    const asks = addresses.flatMap((a) => [
      call(a, pool, 'factory'),
      call(a, pool, 'token0'),
      call(a, pool, 'token1'),
      call(a, pool, key),
    ]);
    const first = await chain(asks);
    const claims = addresses.map((address, i) => {
      const answers = first.slice(i * 4, i * 4 + 4);
      if (!answers.every((answer) => answer.ok)) return undefined;
      try {
        const [owner, token0, token1, fee] = answers.map((answer, k) =>
          read(pool, ['factory', 'token0', 'token1', key][k] as string, (answer as { data: Hex }).data),
        ) as [string, string, string, number];
        return factories.includes(owner.toLowerCase()) ? { address, owner, token0, token1, fee } : undefined;
      } catch {
        return undefined;
      }
    });
    const listing = claims.flatMap((claim) =>
      claim === undefined ? [] : [call(claim.owner, factoryAbi, 'getPool', [claim.token0, claim.token1, claim.fee])],
    );
    // No claim survived the first round: nothing to ask the factory.
    const second = listing.length === 0 ? [] : await chain(listing);
    let next = 0;
    return claims.map((claim): 'ours' | 'foreign' => {
      if (claim === undefined) return 'foreign';
      const answer = second[next++];
      if (answer === undefined || !answer.ok) return 'foreign';
      try {
        return (read(factoryAbi, 'getPool', answer.data) as string).toLowerCase() === claim.address
          ? 'ours'
          : 'foreign';
      } catch {
        return 'foreign';
      }
    });
  };

/** Moves the pool's active liquidity and records the change in its distribution. */
const liquidityMoves = (context: Context, pool: string, lower: number, upper: number, delta: bigint): void => {
  const draft = context.pools.get(pool);
  context.events.liquidity({ tickLower: lower, tickUpper: upper, liquidityDelta: delta });
  // Unknown stays unknown: the next swap carries the active liquidity.
  if (draft.tick === null || draft.liquidity === null) return;
  if (inRange(draft.tick, lower, upper)) draft.liquidity += delta;
};

/** The v3 variant of a protocol that shares Uniswap v3's tick math, factory event and pool functions. */
export const tickV3Variant = ({ variant, poolKey, abi, parse, deployments }: TickV3Protocol) =>
  defineVariant({
    name: variant,
    family: 'tick',
    sources: {
      Factory: { role: 'factory', abi: abi.factory },
      Pool: {
        role: 'pool',
        abi: abi.pool,
        address: factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' }),
        verify: verifier(abi.pool, abi.factory, poolKey),
      },
    },
    deployments: deployments
      .filter((deployment) => deployment.variant === variant && deployment.role === 'factory')
      .map((deployment) => ({ chain: deployment.chain, role: 'Factory', address: deployment.address })),
    handlers: {
      'Factory:PoolCreated': ({ event, context }) => {
        const args = parse.poolCreated(event.args);
        context.pools.add(args.pool.toLowerCase(), {
          token0: { kind: 'address', value: args.token0.toLowerCase() },
          token1: { kind: 'address', value: args.token1.toLowerCase() },
          feePpb: args.fee === undefined ? null : feePpb(args.fee),
          tickSpacing: args.tickSpacing,
        });
      },
      'Pool:Initialize': ({ event, context }) => {
        const args = event.args as { sqrtPriceX96: bigint; tick: number };
        const pool = context.pools.get(event.pool);
        pool.sqrtPrice = args.sqrtPriceX96;
        pool.tick = args.tick;
        pool.liquidity = 0n;
      },
      'Pool:Swap': ({ event, context }) => {
        const args = event.args as {
          sender: string;
          amount0: bigint;
          amount1: bigint;
          sqrtPriceX96: bigint;
          liquidity: bigint;
          tick: number;
        };
        const pool = context.pools.get(event.pool);
        pool.sqrtPrice = args.sqrtPriceX96;
        pool.tick = args.tick;
        pool.liquidity = args.liquidity;
        context.events.swap({
          amount0: args.amount0,
          amount1: args.amount1,
          sqrtPrice: args.sqrtPriceX96,
          tick: args.tick,
          liquidity: args.liquidity,
          feePpb: pool.feePpb,
          sender: args.sender.toLowerCase(),
        });
      },
      'Pool:Mint': ({ event, context }) => {
        const args = event.args as { tickLower: number; tickUpper: number; amount: bigint };
        liquidityMoves(context, event.pool, args.tickLower, args.tickUpper, args.amount);
      },
      'Pool:Burn': ({ event, context }) => {
        const args = event.args as { tickLower: number; tickUpper: number; amount: bigint };
        liquidityMoves(context, event.pool, args.tickLower, args.tickUpper, -args.amount);
      },
    },
  });
