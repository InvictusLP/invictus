import type { RawLog } from '@invictus/chains';
import { uniswap } from '@invictus/protocols';
import { toEventSelector } from 'viem';
import type { ChainSource } from './index.ts';
import { decodeManagerLogs } from './logs.ts';

const abi = uniswap.v3.abi.positionManager;
const topic = (name: string): string => {
  const event = abi.find((item) => item.type === 'event' && item.name === name);
  if (event?.type !== 'event') throw new TypeError(`The position manager ABI has no ${name} event`);
  return toEventSelector(event);
};
const TRANSFER = topic('Transfer');
const EVENTS = [topic('IncreaseLiquidity'), topic('DecreaseLiquidity'), topic('Collect')];

const word = (value: string | bigint): string =>
  `0x${(typeof value === 'bigint' ? value : BigInt(value)).toString(16).padStart(64, '0')}`;

/** What the source reads: logs of a block range and the head, on the backfill channel. */
export type ManagerChain = Readonly<{
  head: () => Promise<number>;
  logs: (query: {
    fromBlock: number;
    toBlock: number;
    topics: readonly string[];
    indexed: readonly (readonly string[] | null)[];
  }) => Promise<readonly RawLog[]>;
}>;

export type ManagerSourceOptions = Readonly<{
  chainNo: number;
  chain: ManagerChain;
  /** The block the manager was deployed in: where its logs begin. */
  startBlock: number;
  blocksPerRead: number;
  /** Position tokens asked about in one filter (the node's OR list is bounded at 32). */
  tokensPerQuery: number;
  position: ChainSource['position'];
  timeOf: ChainSource['timeOf'];
}>;

/**
 * Reads a Uniswap v3 style position manager's history of one wallet. First the transfers to or from the wallet, over
 * the manager's whole life, name the tokens it ever touched and the first block it saw one; then, from that block, the
 * liquidity events and every transfer of those tokens, in filters of `tokensPerQuery` tokens. Each range is read in
 * pieces of `blocksPerRead` blocks, so a wallet costs 2 × ⌈blocks ÷ blocksPerRead⌉ calls to find its tokens and
 * 2 × ⌈tokens ÷ tokensPerQuery⌉ × ⌈blocks since ÷ blocksPerRead⌉ to read them.
 */
export function managerSource(options: ManagerSourceOptions): ChainSource {
  const { chain, blocksPerRead, tokensPerQuery } = options;
  const pages = async (
    signal: AbortSignal,
    from: number,
    to: number,
    read: (fromBlock: number, toBlock: number) => Promise<readonly RawLog[]>,
  ): Promise<RawLog[]> => {
    const all: RawLog[] = [];
    for (let fromBlock = from; fromBlock <= to; fromBlock += blocksPerRead) {
      // An aborted backfill stops asking for pages.
      signal.throwIfAborted();
      all.push(...(await read(fromBlock, Math.min(fromBlock + blocksPerRead - 1, to))));
    }
    return all;
  };
  return {
    chainNo: options.chainNo,
    position: options.position,
    timeOf: options.timeOf,
    managerLogs: async (wallet, signal) => {
      const head = await chain.head();
      const me = [word(wallet)];
      const touched = [
        ...(await pages(signal, options.startBlock, head, (fromBlock, toBlock) =>
          chain.logs({ fromBlock, toBlock, topics: [TRANSFER], indexed: [me] }),
        )),
        ...(await pages(signal, options.startBlock, head, (fromBlock, toBlock) =>
          chain.logs({ fromBlock, toBlock, topics: [TRANSFER], indexed: [null, me] }),
        )),
      ];
      if (touched.length === 0) return [];
      const ids = [...new Set(touched.map((log) => log.topics[3] as string))];
      const first = Math.min(...touched.map((log) => Number(BigInt(log.blockNumber))));
      const raw: RawLog[] = [...touched];
      for (let i = 0; i < ids.length; i += tokensPerQuery) {
        signal.throwIfAborted();
        const some = ids.slice(i, i + tokensPerQuery);
        raw.push(
          ...(await pages(signal, first, head, (fromBlock, toBlock) =>
            chain.logs({ fromBlock, toBlock, topics: EVENTS, indexed: [some] }),
          )),
          ...(await pages(signal, first, head, (fromBlock, toBlock) =>
            chain.logs({ fromBlock, toBlock, topics: [TRANSFER], indexed: [null, null, some] }),
          )),
        );
      }
      return decodeManagerLogs(raw);
    },
  };
}
