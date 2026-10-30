// Manual probe against one live, keyless endpoint; never run by `pnpm test`. Three calls in all.
// Usage: RPC_ROBINHOOD_OFFICIAL=<url> pnpm --filter @invictus/chains probe
import {
  createHeaderRing,
  createTransport,
  defaultTransportSettings,
  endpointsFromEnv,
  getLogs,
  type Member,
  MULTICALL3,
  multicall,
  readHead,
} from '../src/index.ts';
import { robinhood } from '../src/registry/robinhood.ts';

const endpoints = endpointsFromEnv(robinhood, process.env);
if (endpoints.length === 0) throw new Error('Set RPC_ROBINHOOD_OFFICIAL to a keyless endpoint');

const transport = createTransport({
  spec: robinhood,
  endpoints,
  settings: defaultTransportSettings,
  clock: { now: () => Date.now() },
  fetch: (url, init) => fetch(url, init),
  log: { warn: (fields, message) => console.log('warn', JSON.stringify(fields), message) },
});
const ring = createHeaderRing();
console.log('endpoints', endpoints.map((e) => `${e.id}(${e.tier})`).join(','));

const head = await readHead(transport, 'live', ring);
console.log('head', head.number, 'hash ok');

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const logs = await getLogs(
  transport,
  'live',
  { fromBlock: head.number - 20, toBlock: head.number, topics: [TRANSFER] },
  ring,
);
console.log('getLogs blocks', head.number - 20, '-', head.number, 'logs', logs.length, 'validation passed');

const members: Member[] = [
  { target: MULTICALL3, callData: '0x42cbb15c' as const }, // getBlockNumber()
  { target: MULTICALL3, callData: '0x3408e470' as const }, // getChainId()
];
const results = await multicall(transport, 'live', members, {
  gasPerMember: 1_000_000,
  maxReturnBytes: 1024,
  maxMembers: 100,
});
console.log('multicall', results.map((r) => (r.ok ? `ok ${BigInt(r.data)}` : 'failed')).join(', '));
console.log('stats', JSON.stringify(transport.stats()));
