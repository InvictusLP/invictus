import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { startCheckpoint } from '@invictus/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { outputOf, POOLS, swapAt } from './fixtures.ts';

const run = promisify(execFile);
const V3_SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67';
const hex = (n: number, length = 0) => `0x${n.toString(16).padStart(length, '0')}`;
const POOL = POOLS[0] as string;
const swaps = [swapAt(POOL, 1_800_000_030, 1, 2n ** 96n, 10n), swapAt(POOL, 1_800_000_050, 2, 2n ** 96n, 20n)];
const [FIRST, LAST] = swaps.map((swap) => swap.event.block) as [number, number];

const logOf = (block: number, logIndex: number, tx: number) => ({
  address: POOL,
  topics: [V3_SWAP],
  data: '0x',
  blockNumber: hex(block),
  blockHash: hex(block, 64),
  transactionHash: hex(tx, 64),
  transactionIndex: '0x0',
  logIndex: hex(logIndex),
});
const stored = swaps.map((swap) => logOf(swap.event.block, swap.event.logIndex, Number(BigInt(swap.event.txHash))));

describe('scripts/verify-range.ts against a node that answers over HTTP', () => {
  let database: TestDatabase;
  let server: Server;
  let url: string;
  let logs: ReturnType<typeof logOf>[] = [];
  const receipts = new Map<string, string>();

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
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: [unknown] };
        const block = (tag: unknown) => (tag === 'latest' ? LAST + 5 : Number(BigInt(tag as string)));
        const result =
          method === 'eth_getBlockByNumber'
            ? {
                number: hex(block(params[0])),
                hash: hex(block(params[0]), 64),
                parentHash: hex(block(params[0]) - 1, 64),
                logsBloom: `0x${'0'.repeat(512)}`,
                timestamp: '0x1',
              }
            : method === 'eth_getLogs'
              ? logs.filter((log) => {
                  const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
                  const at = Number(BigInt(log.blockNumber));
                  return at >= Number(BigInt(fromBlock)) && at <= Number(BigInt(toBlock));
                })
              : method === 'eth_getTransactionReceipt'
                ? receipts.has(params[0] as string)
                  ? { blockHash: receipts.get(params[0] as string) }
                  : null
                : null;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server.close();
    await database.close();
  });

  const verify = async () => {
    try {
      const { stdout } = await run(
        'node',
        [
          'scripts/verify-range.ts',
          '--chain',
          'eip155:4663',
          '--from',
          String(FIRST),
          '--to',
          String(LAST),
          '--span',
          '4',
        ],
        {
          env: {
            PATH: process.env.PATH,
            INVICTUS_ENV: 'local',
            DATABASE_URL: database.url,
            RPC_ROBINHOOD_SECONDARY: url,
          },
        },
      );
      return { code: 0, out: JSON.parse(stdout) as Record<string, unknown> };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return {
        code: failed.code,
        out: failed.stdout ? (JSON.parse(failed.stdout) as Record<string, unknown>) : failed.stderr,
      };
    }
  };

  it('exits 0 when the other operator holds exactly the stored swaps', async () => {
    logs = stored;
    expect(await verify()).toMatchObject({
      code: 0,
      out: { stored: 2, logs: 2, missing: [], surplus: [] },
    });
  }, 120_000);

  it('exits 1 and names a swap the other operator has and we lack, once its receipt confirms it', async () => {
    const extra = logOf(FIRST + 3, 7, 500);
    logs = [...stored, extra];
    receipts.set(hex(500, 64), hex(FIRST + 3, 64));
    expect(await verify()).toMatchObject({
      code: 1,
      out: { missing: [{ block: FIRST + 3, logIndex: 7 }], surplus: [] },
    });
  }, 120_000);

  it('exits 1 and names a stored swap the other operator lacks when its receipt is in another block', async () => {
    logs = stored.slice(0, 1);
    receipts.set(hex(Number(BigInt((swaps[1] as (typeof swaps)[number]).event.txHash)), 64), hex(LAST + 1, 64));
    const { code, out } = await verify();
    expect(code).toBe(1);
    expect(out).toMatchObject({
      missing: [],
      surplus: [{ blockHash: hex(LAST, 64), logIndex: swaps[1]?.event.logIndex }],
    });
  }, 120_000);

  it('exits 2 with the reason on a range past the other operator head', async () => {
    const result = await run(
      'node',
      ['scripts/verify-range.ts', '--chain', 'eip155:4663', '--from', '1', '--to', String(LAST + 99)],
      {
        env: {
          PATH: process.env.PATH,
          INVICTUS_ENV: 'local',
          DATABASE_URL: database.url,
          RPC_ROBINHOOD_SECONDARY: url,
        },
      },
    ).catch((error: { code: number; stderr: string }) => error);
    expect(result).toMatchObject({ code: 2 });
    expect((result as { stderr: string }).stderr).toContain('past the other operator');
  }, 120_000);

  it.each([
    [['--from', '9', '--to', '3'], 'is after --to'],
    [['--from', '1', '--to', '3', '--span'], '--span needs a value'],
    [['--from', '1', '--to', '3', '--span', '1001'], '--span must be between 1 and 1000'],
  ])(
    'exits 2 on a usage mistake: %j',
    async (args, reason) => {
      const result = await run('node', ['scripts/verify-range.ts', '--chain', 'eip155:4663', ...args], {
        env: {
          PATH: process.env.PATH,
          INVICTUS_ENV: 'local',
          DATABASE_URL: database.url,
          RPC_ROBINHOOD_SECONDARY: url,
        },
      }).catch((error: { code: number; stderr: string }) => error);
      expect(result).toMatchObject({ code: 2 });
      expect((result as { stderr: string }).stderr).toContain(reason);
    },
    120_000,
  );

  it('exits 2 when more than one endpoint is configured, since the transport would answer from the first that works', async () => {
    const result = await run(
      'node',
      ['scripts/verify-range.ts', '--chain', 'eip155:4663', '--from', '1', '--to', '3'],
      {
        env: {
          PATH: process.env.PATH,
          INVICTUS_ENV: 'local',
          DATABASE_URL: database.url,
          RPC_ROBINHOOD_PRIMARY: url,
          RPC_ROBINHOOD_SECONDARY: url,
        },
      },
    ).catch((error: { code: number; stderr: string }) => error);
    expect(result).toMatchObject({ code: 2 });
    expect((result as { stderr: string }).stderr).toContain('exactly one endpoint');
  }, 120_000);
});
