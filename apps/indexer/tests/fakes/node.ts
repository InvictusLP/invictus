// A JSON-RPC node for a chain that mines a block every `blockMs` with one Swap log in it. It answers what the indexer
// asks (`eth_getBlockByNumber`, `eth_getLogs`, `eth_getTransactionReceipt`, and `eth_call` for Multicall, where every
// member fails, so an emitter nobody knows is found foreign). Run it alone for a synthetic soak:
//
//   node tests/fakes/node.ts --port 18545 --block-ms 100
//
// and point `RPC_ROBINHOOD_PRIMARY` at it. Blocks are numbered from `start`; the hash of block `n` is derived from `n`.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { uniswapLogs } from '@invictus/protocols/tests';
import { decodeFunctionData, encodeFunctionResult, parseAbi } from 'viem';

const multicallAbi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
]);
const recorded = uniswapLogs.find((entry) => entry.variant === 'v3' && entry.event === 'Swap');
if (recorded === undefined) throw new Error('no recorded v3 swap to serve');
const template = recorded;

const pad = (n: number, length: number) => n.toString(16).padStart(length, '0');
const hashOf = (n: number): string => `0x${pad(n, 64)}`;

export type FakeNode = Readonly<{ url: string; head: () => number; close: () => Promise<void> }>;

export async function startFakeNode(options: { start: number; blockMs: number; port?: number }): Promise<FakeNode> {
  const { start, blockMs, port = 0 } = options;
  const startedAt = Date.now();
  const head = () => start + Math.floor((Date.now() - startedAt) / blockMs);
  const header = (n: number) => ({
    number: `0x${n.toString(16)}`,
    hash: hashOf(n),
    parentHash: hashOf(n - 1),
    logsBloom: `0x${'f'.repeat(512)}`,
    timestamp: `0x${(1_800_000_000 + Math.floor((n * blockMs) / 1000)).toString(16)}`,
  });
  const log = (n: number) => ({
    address: template.log.address,
    topics: template.log.topics,
    data: template.log.data,
    blockNumber: `0x${n.toString(16)}`,
    blockHash: hashOf(n),
    transactionHash: hashOf(n + 1_000_000_000),
    transactionIndex: '0x0',
    logIndex: '0x0',
  });
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case 'eth_getBlockByNumber': {
        const tag = params[0] as string;
        const n = tag === 'latest' ? head() : Number(BigInt(tag));
        return n > head() ? null : header(n);
      }
      case 'eth_getLogs': {
        const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
        const [from, to] = [Number(BigInt(fromBlock)), Math.min(Number(BigInt(toBlock)), head())];
        return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => log(from + i));
      }
      case 'eth_getTransactionReceipt': {
        const n = Number(BigInt(params[0] as string)) - 1_000_000_000;
        return n >= start && n <= head() ? { blockHash: hashOf(n) } : null;
      }
      case 'eth_call': {
        const { data } = params[0] as { data: `0x${string}` };
        const { args } = decodeFunctionData({ abi: multicallAbi, data });
        const calls = (args as [readonly unknown[]])[0];
        return encodeFunctionResult({
          abi: multicallAbi,
          functionName: 'aggregate3',
          result: calls.map(() => ({ success: false, returnData: '0x' as const })),
        });
      }
      default:
        throw new Error(`unsupported ${method}`);
    }
  };
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      response.setHeader('content-type', 'application/json');
      try {
        response.end(JSON.stringify({ jsonrpc: '2.0', id, result: answer(method, params) }));
      } catch (error) {
        response.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: String(error) } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    head,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = (name: string, fallback: number) => {
    const at = process.argv.indexOf(`--${name}`);
    return at === -1 ? fallback : Number(process.argv[at + 1]);
  };
  const node = await startFakeNode({ start: 1_000_000, blockMs: flag('block-ms', 100), port: flag('port', 18_545) });
  process.stdout.write(`fake node on ${node.url}\n`);
}
