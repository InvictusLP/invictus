import type { Header, RawLog } from '@invictus/chains';
import { revisionOf } from '@invictus/data';
import { uniswap } from '@invictus/protocols';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { firstBlockAt } from './blocks.ts';
import { type ChainLogs, readTopicLogs } from './logs.ts';
import { replaySwaps } from './replay.ts';

const Q96 = 2n ** 96n;
const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex;
const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

function swapLog(block: number, logIndex: number, amount0: bigint, amount1: bigint, sqrtPrice: bigint): RawLog {
  const topics = encodeEventTopics({
    abi: uniswap.v3.abi.pool,
    eventName: 'Swap',
    args: { sender: address(1), recipient: address(2) },
  } as never);
  const data = encodeAbiParameters(
    [{ type: 'int256' }, { type: 'int256' }, { type: 'uint160' }, { type: 'uint128' }, { type: 'int24' }],
    [amount0, amount1, sqrtPrice, 1000n, 0],
  );
  return {
    address: address(9),
    topics: topics as string[],
    data,
    blockNumber: `0x${block.toString(16)}`,
    blockHash: word(block),
    transactionHash: word(1),
    transactionIndex: '0x0',
    logIndex: `0x${logIndex.toString(16)}`,
  };
}

describe('replaySwaps', () => {
  it('turns Swap logs into candle swaps in the indexer’s order, with unsigned amounts and the block’s time', () => {
    const { swaps, skipped } = replaySwaps({
      logs: [swapLog(7, 3, -5n, 9n, 2n * Q96), swapLog(8, 0, 4n, -6n, Q96)],
      timeOf: (block) => block * 100,
      decimals0: 18,
      decimals1: 18,
    });
    expect(skipped).toBe(0);
    expect(swaps.map((swap) => [swap.revision, swap.time, swap.amount0, swap.amount1, swap.price.numerator])).toEqual([
      [revisionOf(7, 3), 700, 5n, 9n, 4n],
      [revisionOf(8, 0), 800, 4n, 6n, 1n],
    ]);
  });

  it('counts a log that is not a priced Swap and never turns it into one', () => {
    const other = { ...swapLog(7, 0, 1n, 1n, Q96), topics: [word(77)] };
    const unpriced = swapLog(7, 1, 1n, 1n, 0n);
    const { swaps, skipped } = replaySwaps({
      logs: [other, unpriced],
      timeOf: () => 1,
      decimals0: 18,
      decimals1: 18,
    });
    expect([swaps.length, skipped]).toEqual([0, 2]);
  });

  it('refuses a block whose time was not read', () => {
    expect(() =>
      replaySwaps({ logs: [swapLog(7, 0, 1n, 1n, Q96)], timeOf: () => undefined, decimals0: 18, decimals1: 18 }),
    ).toThrow('block 7');
  });
});

// Block n is at time 10 n.
const header = (number: number): Header => ({
  number,
  hash: word(number),
  parentHash: word(0),
  logsBloom: '0x',
  timestamp: number * 10,
});

describe('firstBlockAt', () => {
  const head = header(1000);
  const reads: number[] = [];
  const headerAt = async (n: number) => {
    reads.push(n);
    return header(n);
  };
  it.each([
    [0, 0],
    [1, 1],
    [10, 1],
    [11, 2],
    [10_000, 1000],
    [10_001, 1001],
  ])('finds the first block at or after time %i: %i', async (time, block) => {
    expect(await firstBlockAt(time, head, headerAt)).toBe(block);
  });
  it('reads about log2 of the head', async () => {
    reads.length = 0;
    await firstBlockAt(5000, head, headerAt);
    expect(reads.length).toBeLessThanOrEqual(11);
  });
});

describe('readTopicLogs', () => {
  it('reads the block range of the seconds in pieces and keeps the time of every block with a log', async () => {
    const asked: [number, number][] = [];
    const chain: ChainLogs = {
      head: async () => header(1000),
      headerAt: async (n) => header(n),
      logs: async ({ fromBlock, toBlock }) => {
        asked.push([fromBlock, toBlock]);
        const block = fromBlock + 1;
        return { logs: [swapLog(block, 0, 1n, 1n, Q96)], headers: new Map([[block, header(block)]]) };
      },
    };
    const read = await readTopicLogs(chain, {
      address: address(9),
      topic0: word(1),
      from: 100,
      to: 160,
      blocksPerRead: 4,
    });
    // Seconds 100 to 159 are blocks 10 to 15.
    expect(asked).toEqual([
      [10, 13],
      [14, 15],
    ]);
    expect(read.logs).toHaveLength(2);
    expect([read.timeOf(11), read.timeOf(15), read.timeOf(12)]).toEqual([110, 150, undefined]);
  });

  it('stops at the head when the seconds reach past it', async () => {
    const asked: [number, number][] = [];
    const chain: ChainLogs = {
      head: async () => header(20),
      headerAt: async (n) => header(n),
      logs: async ({ fromBlock, toBlock }) => {
        asked.push([fromBlock, toBlock]);
        return { logs: [], headers: new Map() };
      },
    };
    await readTopicLogs(chain, { address: address(9), topic0: word(1), from: 150, to: 10_000, blocksPerRead: 100 });
    expect(asked).toEqual([[15, 20]]);
  });
});
