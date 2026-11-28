import type { RawLog } from '@invictus/chains';
import { uniswapPositionLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { type ManagerChain, managerSource } from './source.ts';

const logs = uniswapPositionLogs.map((recorded) => recorded.log as unknown as RawLog);
const WALLET = '0x73991a25c818bf1f1128deaab1492d45638de0d3';

describe('managerSource', () => {
  it('finds nothing, in the calls of the first sweep alone, for a wallet that never touched a token', async () => {
    const asked: number[] = [];
    const chain: ManagerChain = {
      head: async () => 99,
      logs: async ({ fromBlock }) => {
        asked.push(fromBlock);
        return [];
      },
    };
    const source = managerSource({
      chainNo: 1,
      chain,
      startBlock: 0,
      blocksPerRead: 40,
      tokensPerQuery: 32,
      position: async () => undefined,
      timeOf: async () => new Date(0),
    });
    expect(await source.managerLogs(WALLET, new AbortController().signal)).toEqual([]);
    // Two filters (to and from the wallet) over three pages: 0, 40 and 80.
    expect(asked).toEqual([0, 40, 80, 0, 40, 80]);
  });

  it.each([0, 1, 4, 7, 10])('stops issuing page requests when aborted after %s reads', async (abortAfter) => {
    const transfer = logs.find((log) => log.topics.length === 4);
    if (!transfer) throw new Error('no recorded transfer');
    const controller = new AbortController();
    const reason = new Error('backfill cancelled');
    let reads = 0;
    if (abortAfter === 0) controller.abort(reason);
    const first = Number(BigInt(transfer.blockNumber));
    const source = managerSource({
      chainNo: 1,
      chain: {
        head: async () => first + 2,
        logs: async () => {
          reads += 1;
          if (reads === abortAfter) controller.abort(reason);
          return [transfer];
        },
      },
      startBlock: first,
      blocksPerRead: 1,
      tokensPerQuery: 32,
      position: async () => undefined,
      timeOf: async () => new Date(0),
    });
    await expect(source.managerLogs(WALLET, controller.signal)).rejects.toBe(reason);
    expect(reads).toBe(abortAfter);
  });

  it('names the tokens the wallet touched, then reads their events and transfers in one filter', async () => {
    const transfer = logs.find((log) => log.topics.length === 4);
    if (!transfer) throw new Error('no recorded transfer');
    const queries: string[] = [];
    const chain: ManagerChain = {
      head: async () => Number(BigInt(transfer.blockNumber)),
      logs: async ({ topics, indexed }) => {
        queries.push(`${topics.length}:${indexed.map((i) => (i ? i.length : 'any')).join(',')}`);
        return topics.length === 1 && indexed.length === 1 ? [transfer] : [];
      },
    };
    const source = managerSource({
      chainNo: 1,
      chain,
      startBlock: Number(BigInt(transfer.blockNumber)),
      blocksPerRead: 2_000,
      tokensPerQuery: 32,
      position: async () => undefined,
      timeOf: async () => new Date(0),
    });
    const read = await source.managerLogs(WALLET, new AbortController().signal);
    // To the wallet, from the wallet; then the one token's three liquidity events and its transfers.
    expect(queries).toEqual(['1:1', '1:any,1', '3:1', '1:any,any,1']);
    expect(read.map((log) => log.event)).toEqual(['Transfer']);
  });
  it('keeps the calls to the documented bound: 2 x pages to find tokens, 2 x token groups x pages since the first', async () => {
    const transfer = logs.find((log) => log.topics.length === 4);
    if (!transfer) throw new Error('no recorded transfer');
    const tokens = 70;
    const blocksPerRead = 100;
    const startBlock = 0;
    const head = 999;
    const firstBlock = 100;
    const touched = Array.from({ length: tokens }, (_, id) => ({
      ...transfer,
      blockNumber: `0x${firstBlock.toString(16)}`,
      topics: [...transfer.topics.slice(0, 3), `0x${id.toString(16).padStart(64, '0')}`],
    }));
    let calls = 0;
    const chain: ManagerChain = {
      head: async () => head,
      logs: async ({ fromBlock, indexed }) => {
        calls += 1;
        // Only the first page of the sweep for transfers to the wallet names the tokens.
        return fromBlock === startBlock && indexed.length === 1 ? touched : [];
      },
    };
    const source = managerSource({
      chainNo: 1,
      chain,
      startBlock,
      blocksPerRead,
      tokensPerQuery: 32,
      position: async () => undefined,
      timeOf: async () => new Date(0),
    });
    await source.managerLogs(WALLET, new AbortController().signal);
    const find = 2 * Math.ceil((head - startBlock + 1) / blocksPerRead);
    const read = 2 * Math.ceil(tokens / 32) * Math.ceil((head - firstBlock + 1) / blocksPerRead);
    expect(calls).toBe(find + read);
    expect(calls).toBe(74);
  });
});
