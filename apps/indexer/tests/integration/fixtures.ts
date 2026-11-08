import { revisionOf } from '@invictus/data';
import { binPriceX128 } from '@invictus/protocols';
import { emptyDraft } from '../../src/engine/define.ts';
import type { BatchOutput, LiquidityEvent, SwapEvent } from '../../src/engine/indexing/context.ts';
import type { IndexedEvent } from '../../src/engine/indexing/decode.ts';

export const POOLS = ['0x00000000000000000000000000000000000000a1', '0x00000000000000000000000000000000000000a2'];

const hex = (n: number, length: number) => `0x${n.toString(16).padStart(length, '0')}`;

/**
 * A swap of `pool` in the block at `timeSec` (blocks are two seconds, and a block has one time), with its own log
 * index so no two swaps share a place.
 */
/** A swap of a tick pool, which carries its root price, tick and liquidity. */
export type TickSwapEvent = Extract<SwapEvent, { sqrtPrice: bigint }>;

export function swapAt(pool: string, timeSec: number, n: number, sqrtPrice: bigint, amount0: bigint): TickSwapEvent {
  const block = Math.floor(timeSec / 2);
  const logIndex = n % 1000;
  const event: IndexedEvent = {
    key: 'Pool:Swap',
    pair: 'uniswap/v3',
    source: 'Pool',
    emitter: pool,
    args: {},
    block,
    logIndex,
    blockHash: hex(block, 64),
    txHash: hex(n + 1, 64),
    txIndex: 0,
    revision: revisionOf(block, logIndex),
    timeMs: block * 2 * 1000,
  };
  return {
    pool,
    event,
    amount0,
    amount1: -amount0 * 3n,
    sqrtPrice,
    tick: 0,
    liquidity: 1_000_000n,
    feePpb: 3_000_000n,
    sender: '0x00000000000000000000000000000000000000cc',
  };
}

/** A Mint (positive delta) or Burn (negative) of `pool` in `block`, with its own log index. */
export function liquidityAt(
  pool: string,
  block: number,
  n: number,
  tickLower: number,
  tickUpper: number,
  liquidityDelta: bigint,
): LiquidityEvent {
  const logIndex = n % 1000;
  const event: IndexedEvent = {
    key: liquidityDelta > 0n ? 'Pool:Mint' : 'Pool:Burn',
    pair: 'uniswap/v3',
    source: 'Pool',
    emitter: pool,
    args: {},
    block,
    logIndex,
    blockHash: hex(block, 64),
    txHash: hex(n + 1, 64),
    txIndex: 0,
    revision: revisionOf(block, logIndex),
    timeMs: block * 2 * 1000,
  };
  return { pool, event, tickLower, tickUpper, liquidityDelta };
}

export function outputOf(swaps: readonly SwapEvent[], liquidity: readonly LiquidityEvent[] = []): BatchOutput {
  const touched = new Map<string, BatchOutput['touched'] extends ReadonlyMap<string, infer T> ? T : never>();
  for (const swap of swaps) {
    const held = touched.get(swap.pool);
    if (held && held.revision > swap.event.revision) continue;
    touched.set(swap.pool, {
      draft: {
        ...emptyDraft(),
        sqrtPrice: swap.sqrtPrice ?? null,
        tick: swap.tick ?? null,
        liquidity: swap.liquidity ?? null,
        reserve0: swap.reserve0 ?? null,
        reserve1: swap.reserve1 ?? null,
        activeBinId: swap.activeBinId ?? null,
        feePpb: swap.feePpb,
      },
      revision: swap.event.revision,
      block: swap.event.block,
      timeMs: swap.event.timeMs,
    });
  }
  return { swaps, liquidity, registered: [], touched };
}

/** A swap of a constant-product pool: it carries the reserves it left, in the block at `timeSec`. */
export function reserveSwapAt(
  pool: string,
  timeSec: number,
  n: number,
  reserves: readonly [bigint, bigint],
  amount0: bigint,
): SwapEvent {
  const { sqrtPrice: _sqrtPrice, tick: _tick, liquidity: _liquidity, ...base } = swapAt(pool, timeSec, n, 1n, amount0);
  return { ...base, reserve0: reserves[0], reserve1: reserves[1] };
}

/** A swap of a bin pool: it carries the bin it left active and that bin's price, in the block at `timeSec`. */
export function binSwapAt(
  pool: string,
  timeSec: number,
  n: number,
  activeBinId: number,
  binStep: number,
  amount0: bigint,
): SwapEvent {
  const { sqrtPrice: _sqrtPrice, tick: _tick, liquidity: _liquidity, ...base } = swapAt(pool, timeSec, n, 1n, amount0);
  return { ...base, activeBinId, priceX128: binPriceX128(activeBinId, binStep) };
}
