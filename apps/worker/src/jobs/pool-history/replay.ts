import type { RawLog } from '@invictus/chains';
import { type CandleSwap, revisionOf } from '@invictus/data';
import { createEvmDecoder, sqrtPriceToPrice, uniswap } from '@invictus/protocols';

const decode = createEvmDecoder(uniswap.v3.abi.pool);
const abs = (value: bigint): bigint => (value < 0n ? -value : value);

export type Replayed = Readonly<{
  swaps: readonly CandleSwap[];
  /** Logs that were not a priced Swap of the pool: counted, never turned into a swap. */
  skipped: number;
}>;

/**
 * The swaps of a Uniswap v3 pool's logs as candle inputs: the price after the swap from its sqrt price, the unsigned
 * amounts and the position in the chain's order that the indexer gives the same event (`block · 2^32 + log index`), so
 * a rebuilt candle equals the one the indexer would have folded. The time is the block's, which the caller read with
 * the logs; a block without one is an error, not a guess. USD values are not valued here. O(logs).
 */
export function replaySwaps(input: {
  logs: readonly RawLog[];
  timeOf: (block: number) => number | undefined;
  decimals0: number;
  decimals1: number;
}): Replayed {
  const swaps: CandleSwap[] = [];
  let skipped = 0;
  for (const log of input.logs) {
    const decoded = decode(log);
    const args = decoded.ok && decoded.eventName === 'Swap' ? decoded.args : undefined;
    if (args === undefined || (args.sqrtPriceX96 as bigint) <= 0n) {
      skipped += 1;
      continue;
    }
    const block = Number(log.blockNumber);
    const time = input.timeOf(block);
    if (time === undefined) throw new Error(`the time of block ${block} was not read`);
    swaps.push({
      revision: revisionOf(block, Number(log.logIndex)),
      time,
      price: sqrtPriceToPrice(args.sqrtPriceX96 as bigint, input.decimals0, input.decimals1),
      amount0: abs(args.amount0 as bigint),
      amount1: abs(args.amount1 as bigint),
      usd: null,
    });
  }
  return { swaps, skipped };
}
