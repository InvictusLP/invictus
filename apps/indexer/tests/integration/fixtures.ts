import type { BatchOutput, LiquidityEvent, SwapEvent } from '../../src/engine/indexing/context.ts';
import type { IndexedEvent } from '../../src/engine/indexing/decode.ts';
import { revisionOf } from '../../src/engine/indexing/revision.ts';

export const POOLS = ['0x00000000000000000000000000000000000000a1', '0x00000000000000000000000000000000000000a2'];

const hex = (n: number, length: number) => `0x${n.toString(16).padStart(length, '0')}`;

/**
 * A swap of `pool` in the block at `timeSec` (blocks are two seconds, and a block has one time), with its own log
 * index so no two swaps share a place.
 */
export function swapAt(pool: string, timeSec: number, n: number, sqrtPrice: bigint, amount0: bigint): SwapEvent {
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
      draft: { sqrtPrice: swap.sqrtPrice, tick: swap.tick, liquidity: swap.liquidity, feePpb: swap.feePpb, extra: {} },
      revision: swap.event.revision,
      block: swap.event.block,
      timeMs: swap.event.timeMs,
    });
  }
  return { swaps, liquidity, registered: [], touched };
}
