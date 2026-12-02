import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { startCheckpoint } from '@invictus/db';
import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ETHEREUM_SWAP_EVENTS } from '../../scripts/swap-proof.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const run = promisify(execFile);
const hex = (n: number, length = 0) => `0x${n.toString(16).padStart(length, '0')}`;
const POOL = POOLS[0] as string;
const SENDER = '0x2222222222222222222222222222222222222222';
const RECIPIENT = '0x3333333333333333333333333333333333333333';

const swaps = [swapAt(POOL, 1_800_000_020, 1, 2n ** 96n, 10n), swapAt(POOL, 1_800_000_040, 2, 2n ** 96n, 20n)];
const [FIRST, LAST] = swaps.map((swap) => swap.event.block) as [number, number];
const HEAD = LAST + 50;

const swapLogOf = (swap: (typeof swaps)[number]) => {
  const event = ETHEREUM_SWAP_EVENTS['uniswap/v3'];
  const indexed = event.inputs.filter((i) => i.indexed);
  const nonIndexed = event.inputs.filter((i) => !i.indexed);
  const values: Record<string, unknown> = {
    sender: SENDER,
    recipient: RECIPIENT,
    amount0: swap.amount0,
    amount1: swap.amount1,
    sqrtPriceX96: swap.sqrtPrice,
    liquidity: swap.liquidity,
    tick: swap.tick,
  };
  return {
    address: POOL,
    topics: encodeEventTopics({
      abi: [event],
      eventName: 'Swap',
      args: Object.fromEntries(indexed.map((i) => [i.name ?? '', values[i.name ?? '']])),
    }),
    data: encodeAbiParameters(
      nonIndexed,
      nonIndexed.map((i) => values[i.name ?? '']),
    ),
    blockNumber: hex(swap.event.block),
    blockHash: swap.event.blockHash,
    transactionHash: swap.event.txHash,
    transactionIndex: hex(swap.event.txIndex),
    logIndex: hex(swap.event.logIndex),
  };
};

describe('scripts/check-run.ts against a historical local chain', () => {
  let database: TestDatabase;
  let server: Server;
  let url: string;
  let artificialDelayMs = 0;

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), [Buffer.from(POOL.slice(2), 'hex')]);
    await startCheckpoint(database.indexer, { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' });
    const directory: PoolDirectory = new Map([[POOL, { poolId: '1', decimals0: 18, decimals1: 6 }]]);
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      forkBound: 64,
      expect: 0n,
      tip: { block: BigInt(LAST), hash: Buffer.alloc(32, 1) },
      output: outputOf(swaps),
      directory,
    });

    const chainLogs = swaps.map(swapLogOf);
    const headerByBlock = new Map<number, { hash: string; parentHash: string }>(
      swaps.map((s) => [s.event.block, { hash: s.event.blockHash, parentHash: hex(s.event.block - 1, 64) }]),
    );

    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const respond = () => {
          const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: [unknown] };
          const blockNum = (tag: unknown) => (tag === 'latest' ? HEAD : Number(BigInt(tag as string)));
          const result =
            method === 'eth_getBlockByNumber'
              ? (() => {
                  const n = blockNum(params[0]);
                  const known = headerByBlock.get(n);
                  return {
                    number: hex(n),
                    hash: known?.hash ?? hex(n, 64),
                    parentHash: known?.parentHash ?? hex(n - 1, 64),
                    logsBloom: `0x${'0'.repeat(512)}`,
                    timestamp: '0x1',
                  };
                })()
              : method === 'eth_getLogs'
                ? chainLogs.filter((log) => {
                    const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
                    const at = Number(BigInt(log.blockNumber));
                    return at >= Number(BigInt(fromBlock)) && at <= Number(BigInt(toBlock));
                  })
                : null;
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
        };
        if (artificialDelayMs > 0) setTimeout(respond, artificialDelayMs);
        else respond();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.close();
  });

  it('verifies historical swaps when chain head is above the swap range', async () => {
    const { stdout } = await run(
      'node',
      [
        'scripts/check-run.ts',
        '--chain',
        'eip155:4663',
        '--from',
        String(FIRST),
        '--to',
        String(LAST),
        '--span',
        '10',
        '--timeout-ms',
        '15000',
      ],
      {
        env: {
          ...process.env,
          INVICTUS_ENV: 'local',
          DATABASE_URL: database.url,
          RPC_ROBINHOOD_FREE: url,
        },
      },
    );
    const report = JSON.parse(stdout.trim()) as {
      ok: boolean;
      reason: string;
      chainSwaps: number;
      storedSwaps: number;
      matched: number;
    };
    expect(report).toMatchObject({
      ok: true,
      reason: 'ok',
      checkpointBlock: String(LAST),
      chainSwaps: 2,
      storedSwaps: 2,
      matched: 2,
    });
  });

  it('refuses a range beyond the stored swap checkpoint even when the operator returns no more logs', async () => {
    const error = await run(
      'node',
      ['scripts/check-run.ts', '--chain', 'eip155:4663', '--from', String(FIRST), '--to', String(LAST + 1)],
      {
        env: {
          ...process.env,
          INVICTUS_ENV: 'local',
          DATABASE_URL: database.url,
          RPC_ROBINHOOD_FREE: url,
        },
      },
    ).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 2, stderr: expect.stringContaining('past the stored swap checkpoint') });
  });

  it('exits 2 when the total timeout budget expires during head or log reads', async () => {
    artificialDelayMs = 250;
    try {
      const error = await run(
        'node',
        [
          'scripts/check-run.ts',
          '--chain',
          'eip155:4663',
          '--from',
          String(FIRST),
          '--to',
          String(LAST),
          '--timeout-ms',
          '50',
        ],
        {
          env: {
            ...process.env,
            INVICTUS_ENV: 'local',
            DATABASE_URL: database.url,
            RPC_ROBINHOOD_FREE: url,
          },
        },
      ).catch((err: unknown) => err);
      expect((error as { code?: number; stderr?: string }).code).toBe(2);
      expect((error as { stderr?: string }).stderr).toContain('timed out');
    } finally {
      artificialDelayMs = 0;
    }
  });
});
