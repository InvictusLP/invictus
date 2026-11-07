import type { Header, RawLog } from '@invictus/chains';
import { firstBlockAt } from './blocks.ts';

/** What the worker reads of one chain to replay a pool: the head, a header, and the logs of a block range with theirs. */
export type ChainLogs = Readonly<{
  head: () => Promise<Header>;
  headerAt: (block: number) => Promise<Header>;
  logs: (query: {
    fromBlock: number;
    toBlock: number;
    address: string;
    topic0: string;
  }) => Promise<{ logs: RawLog[]; headers: ReadonlyMap<number, Header> }>;
}>;

export type SwapLogs = Readonly<{
  logs: readonly RawLog[];
  /** The time of every block that holds a log, from its header. */
  timeOf: (block: number) => number | undefined;
}>;

/**
 * The logs of one topic of one contract in the seconds `[from, to)`: the block range of those seconds is found by
 * bisection, then read in pieces of `blocksPerRead` blocks (an answer too long for one read is the node's to refuse).
 * Logs come back in block order. An unreached `to` (the head is older) ends at the head: what the chain has not
 * produced is not replayed.
 */
export async function readTopicLogs(
  chain: ChainLogs,
  options: { address: string; topic0: string; from: number; to: number; blocksPerRead: number },
): Promise<SwapLogs> {
  const head = await chain.head();
  const first = await firstBlockAt(options.from, head, chain.headerAt);
  const end = Math.min((await firstBlockAt(options.to, head, chain.headerAt)) - 1, head.number);
  const logs: RawLog[] = [];
  const times = new Map<number, number>();
  for (let fromBlock = first; fromBlock <= end; fromBlock += options.blocksPerRead) {
    const toBlock = Math.min(fromBlock + options.blocksPerRead - 1, end);
    const read = await chain.logs({ fromBlock, toBlock, address: options.address, topic0: options.topic0 });
    logs.push(...read.logs);
    for (const [block, header] of read.headers) times.set(block, header.timestamp);
  }
  return { logs, timeOf: (block) => times.get(block) };
}
