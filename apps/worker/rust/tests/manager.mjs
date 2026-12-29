import { uniswap } from '@invictus/protocols';
import { encodeAbiParameters, encodeEventTopics, padHex, toHex } from 'viem';
import { managerSource } from '../../src/jobs/wallet-backfill/source.ts';
import { positionRef } from '../../src/jobs/wallet-backfill/sources.ts';
import { fixture } from './fixture.mjs';

const abi = uniswap.v3.abi.positionManager;
const account = toHex(10, { size: 20 });
const address = toHex(11, { size: 20 });
const tokenId = 0x123n;
const logs = ['Transfer', 'IncreaseLiquidity', 'DecreaseLiquidity', 'Collect'].map((eventName, i) => {
  const args = {
    from: address,
    to: account,
    tokenId,
    liquidity: 9n,
    amount0: 1n << 200n,
    amount1: 7n,
    recipient: account,
  };
  const fields = abi.find((e) => e.type === 'event' && e.name === eventName).inputs.filter((field) => !field.indexed);
  return {
    address,
    blockNumber: toHex(i + 3),
    blockHash: padHex(toHex(i + 3)),
    transactionIndex: '0x0',
    transactionHash: padHex(toHex(1)),
    logIndex: toHex(i),
    topics: encodeEventTopics({ abi, eventName, args }),
    data: encodeAbiParameters(
      fields,
      fields.map((f) => args[f.name]),
    ),
  };
});
const requests = [];
const source = managerSource({
  chainNo: 1,
  startBlock: 1,
  blocksPerRead: 3,
  tokensPerQuery: 2,
  chain: {
    head: async () => 6,
    logs: async ({ fromBlock, toBlock, topics, indexed }) => {
      const filters = [topics, ...indexed];
      requests.push([fromBlock, toBlock, filters]);
      return logs.filter(
        (log) =>
          Number(log.blockNumber) >= fromBlock &&
          Number(log.blockNumber) <= toBlock &&
          filters.every((values, i) => !values || values.includes(log.topics[i])),
      );
    },
  },
});
const entries = await source.managerLogs(account, new AbortController().signal);
const expected = entries.map((e) => ({
  block: Number(e.block),
  idx: e.logIndex,
  tx: e.txHash.slice(2),
  position_ref: positionRef(e.tokenId).toString('hex'),
  event: e.event,
  ...(e.event === 'Transfer'
    ? { sender: e.from.slice(2).toLowerCase(), receiver: e.to.slice(2).toLowerCase() }
    : { a0: String(e.amount0), a1: String(e.amount1) }),
}));
fixture(
  new URL('fixtures/manager.json', import.meta.url),
  JSON.stringify({ account, address, logs, requests, expected }),
);
