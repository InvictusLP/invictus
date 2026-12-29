import { createHeaderRing, getLogsWithHeaders } from '@invictus/chains';
import { channelTiers } from '../../../../packages/chains/src/transport/channels.ts';
import { defaultTransportSettings } from '../../../../packages/chains/src/transport/settings.ts';
import { firstBlockAt } from '../../src/jobs/pool-history/blocks.ts';
import { replaySwaps } from '../../src/jobs/pool-history/replay.ts';
import { Q96, swapLog } from '../../tests/fakes/swap-log.ts';
import { fixture } from './fixture.mjs';

const logs = [swapLog(7, 3, -(1n << 159n), 9n, 2n * Q96), swapLog(8, 0, 4n, -6n, Q96)];
let params;
await getLogsWithHeaders(
  {
    call: async (request) => {
      params = request.params;
      return [];
    },
  },
  'backfill',
  { fromBlock: 7, toBlock: 8, address: [logs[0].address], topics: [logs[0].topics[0]] },
  createHeaderRing(256),
  async () => {
    throw Error('unexpected header');
  },
  8,
);
const headers = [];
let outstanding = 0;
let peak = 0;
await getLogsWithHeaders(
  { call: async () => [logs[0], logs[1], logs[0]] },
  'backfill',
  { fromBlock: 7, toBlock: 8, address: [logs[0].address], topics: [logs[0].topics[0]] },
  createHeaderRing(256),
  async (block) => {
    headers.push(block);
    peak = Math.max(peak, ++outstanding);
    await Promise.resolve();
    outstanding--;
    return { number: block, timestamp: block * 100, hash: logs[block - 7].blockHash };
  },
  2,
);
const { swaps } = replaySwaps({ logs, timeOf: (block) => 100 * block, decimals0: 18, decimals1: 18 });
const header = (number) => ({ number, timestamp: number * 100 });
const ranges = [];
for (const at of [0, 1, 699, 700, 701, 1000, 1001]) {
  const trace = [];
  const first = await firstBlockAt(at, header(10), async (n) => {
    trace.push(n);
    return header(n);
  });
  ranges.push({ at, first, trace });
}
fixture(
  new URL('fixtures/logs.json', import.meta.url),
  JSON.stringify({
    logs,
    params,
    headers,
    peak,
    backfill: channelTiers.backfill,
    parallel: defaultTransportSettings.backfill.concurrency,
    ranges,
    swaps: swaps.map((s) => [s.time, s.amount0.toString(), s.amount1.toString(), s.revision.toString()]),
  }),
);
