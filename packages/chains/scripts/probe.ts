// Manual probe against one live, keyless endpoint; never run by `pnpm test`. Three calls in all.
// Usage: RPC_<SLUG>_<TIER>=<url> pnpm --filter @invictus/chains probe [slug] [poolManager]   (slug defaults to robinhood)
// The URL comes from the operator's environment, not from untrusted input, so the plain global `fetch` is used.
import {
  createHeaderRing,
  createTransport,
  defaultTransportSettings,
  endpointsFromEnv,
  evmChains,
  getLogs,
  type Member,
  MULTICALL3,
  multicall,
  readHead,
} from '../src/index.ts';

const slug = (process.argv[2] ?? 'robinhood').toUpperCase();
const spec = evmChains.find((chain) => chain.slug === slug);
if (!spec) throw new Error(`Unknown chain; known: ${evmChains.map((c) => c.slug.toLowerCase()).join(', ')}`);
const endpoints = endpointsFromEnv(spec, process.env);
if (endpoints.length === 0) throw new Error(`Set RPC_${slug}_<TIER> to a keyless endpoint`);

// A Swap on the Uniswap v4 PoolManager, filtered by address and topic as the indexer will: public endpoints refuse
// or rate-limit an unfiltered query. Only the address verified for a chain is built in; give another as the 2nd argument.
const POOL_MANAGERS: Readonly<Record<string, string>> = { BASE: '0x498581ff718922c3f8e6a244956af099b2652b2b' };
const poolManager = process.argv[3] ?? POOL_MANAGERS[slug];
if (!poolManager)
  throw new Error(`No PoolManager address known for ${slug.toLowerCase()}; pass it as the 2nd argument`);
const SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

const transport = createTransport({
  spec,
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

// Only the head's header is in the ring, and a log is trusted only against its block's header: ask for that block.
const query = { fromBlock: head.number, toBlock: head.number, address: [poolManager], topics: [SWAP] };
const logs = await getLogs(transport, 'live', query, ring);
console.log(
  'getLogs block',
  head.number,
  'logs',
  logs.length,
  logs.length > 0 ? 'validation passed' : 'none to validate',
);

const members: Member[] = [
  { target: MULTICALL3, callData: '0x42cbb15c' }, // getBlockNumber()
  { target: MULTICALL3, callData: '0x3408e470' }, // getChainId()
];
const limits = { gasPerMember: 1_000_000, maxReturnBytes: 1024, maxMembers: 100 };
const results = await multicall(transport, 'live', members, limits);
console.log('multicall', results.map((r) => (r.ok ? `ok ${BigInt(r.data)}` : 'failed')).join(', '));
console.log('stats', JSON.stringify(transport.stats()));
