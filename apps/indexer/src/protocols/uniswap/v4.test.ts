import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v4Variant } from './v4.ts';

const pool = 'manager:pool';
const chain = createChainId('eip155:4663');

function event(key: string, args: Record<string, unknown>, order: number): IndexedEvent {
  return {
    key,
    pair: 'uniswap/v4',
    source: 'PoolManager',
    emitter: 'manager',
    args,
    block: 1,
    logIndex: order,
    blockHash: 'hash',
    txHash: 'transaction',
    txIndex: 0,
    revision: BigInt(order),
    timeMs: 1000,
  };
}

const route = (entry: IndexedEvent) => ({ pool, handler: v4Variant.handlers[entry.key] });

describe('uniswap v4 fees', () => {
  it.each([
    { configured: 3000, expected: 3_000_000n },
    { configured: 0x800000, expected: null },
  ])('preserves the configured fee $configured across swaps and batches', ({ configured, expected }) => {
    const initial = createBatchContext(chain, new Map());
    dispatch(
      [
        event(
          'PoolManager:Initialize',
          {
            id: `0x${'ab'.repeat(32)}`,
            currency0: `0x${'11'.repeat(20)}`,
            currency1: `0x${'22'.repeat(20)}`,
            tickSpacing: 60,
            hooks: '0x0000000000000000000000000000000000000000',
            fee: configured,
            sqrtPriceX96: 1n,
            tick: 0,
          },
          0,
        ),
      ],
      route,
      initial,
    );
    expect(initial.output().registered[0]?.info.feePpb).toBe(expected);
    const batch = createBatchContext(
      chain,
      new Map([...initial.output().touched].map(([key, touched]) => [key, touched.draft])),
    );
    const swap = (fee: number, order: number) =>
      event(
        'PoolManager:Swap',
        {
          sender: '0xABC',
          amount0: -1n,
          amount1: 2n,
          sqrtPriceX96: 3n,
          liquidity: 4n,
          tick: 5,
          fee,
        },
        order,
      );
    dispatch([swap(500, 1), swap(0, 2), swap(1000, 3)], route, batch);

    expect(batch.output().touched.get(pool)?.draft.feePpb).toBe(expected);
    expect(batch.output().swaps.map((entry) => entry.feePpb)).toEqual([500_000n, 0n, 1_000_000n]);
  });
});

describe('uniswap v4 liquidity', () => {
  it('records each ModifyLiquidity as a change of the distribution, and a zero delta as none', () => {
    const batch = createBatchContext(
      chain,
      new Map([[pool, { ...emptyDraft(), sqrtPrice: 1n, tick: 0, liquidity: 10n, feePpb: 0n }]]),
    );
    const modify = (liquidityDelta: bigint, order: number) =>
      event('PoolManager:ModifyLiquidity', { tickLower: -60, tickUpper: 60, liquidityDelta }, order);
    dispatch([modify(5n, 1), modify(0n, 2), modify(-2n, 3)], route, batch);

    expect(
      batch.output().liquidity.map((entry) => [entry.pool, entry.tickLower, entry.tickUpper, entry.liquidityDelta]),
    ).toEqual([
      [pool, -60, 60, 5n],
      [pool, -60, 60, -2n],
    ]);
    expect(batch.output().touched.get(pool)?.draft.liquidity).toBe(13n);
  });
});
