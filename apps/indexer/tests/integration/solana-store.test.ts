import { CasError, getCheckpoint, startCheckpoint } from '@invictus/db';
import { base58 } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { type StoredSwap, writeSolanaSwaps } from '../../src/chains/solana/store.ts';
import { extractSwaps } from '../../src/chains/solana/swaps.ts';
import type { PoolDirectory } from '../../src/engine/store/flush.ts';
import recorded from '../fixtures/solana-transactions.json' with { type: 'json' };
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';

const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: 'pool' };
const directory: PoolDirectory = new Map([['pool', { poolId: '1', decimals0: 9, decimals1: 6 }]]);
const signature = (n: number) => base58(new Uint8Array(64).fill(n));
const blockHash = new Uint8Array(32).fill(9);
// Q64.64 square-root price 1.0 (2^64), as the program writes it.
const swap = (n: number, over: Partial<StoredSwap> = {}): StoredSwap => ({
  pool: 'pool',
  signature: signature(n),
  slot: 1_000 + n,
  ordinal: 0,
  amount0: 1_000_000_000n,
  amount1: -150_000_000n,
  feePpb: 2_500_000n,
  sender: base58(new Uint8Array(32).fill(5)),
  sqrtPrice: 1n << 64n,
  tick: 0,
  liquidity: 5n,
  activeBinId: null,
  blockHash,
  timeMs: 1_700_000_000_000 + n * 1_000,
  ...over,
});

describe('storing Solana swaps', () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
  });
  const open = async () => {
    const database = await createTestDatabase(inject('databaseUrl'), [Buffer.alloc(20, 1)]);
    databases.push(database);
    await startCheckpoint(database.indexer, key);
    return database;
  };
  const write = (database: TestDatabase, expect: bigint, swaps: readonly StoredSwap[]) =>
    writeSolanaSwaps({
      db: database.indexer,
      chainNo: CHAIN_NO,
      pool: 'pool',
      expect,
      cursor: signature(9),
      swaps,
      directory,
    });

  it('keys a swap by its signature and ordinal, keeps what the event did not state as null, and folds candles', async () => {
    const database = await open();
    const batch = [swap(1), swap(2, { sender: null, feePpb: null, liquidity: null })];
    expect(await write(database, 0n, batch)).toBe(2);
    const { rows } = await sql<{ n: number; sig: number; ordinal: number; sqrt: string | null; sender: string | null }>`
      SELECT row_number() OVER (ORDER BY block_number)::int AS n, octet_length(tx_hash) AS sig, event_ordinal AS ordinal,
        sqrt_price::text AS sqrt, encode(sender, 'hex') AS sender FROM market.swaps ORDER BY block_number`.execute(
      database.owner,
    );
    expect(rows).toEqual([
      { n: 1, sig: 64, ordinal: 0, sqrt: (1n << 96n).toString(), sender: '05'.repeat(32) },
      { n: 2, sig: 64, ordinal: 0, sqrt: (1n << 96n).toString(), sender: null },
    ]);
    const checkpoint = await getCheckpoint(database.indexer, key);
    expect([checkpoint?.cursor_block, checkpoint?.revision, checkpoint?.cursor_hash?.length]).toEqual([
      '1002',
      '1',
      64,
    ]);
    const candles = await sql<{ trades: number }>`SELECT trades FROM market.candles_ltf`.execute(database.owner);
    expect(candles.rows.length).toBeGreaterThan(0);
    expect(candles.rows.every((row) => row.trades === 2)).toBe(true);
  });

  it('persists swaps from two pools in one transaction and replays without duplicates', async () => {
    const database = await createTestDatabase(inject('databaseUrl'), [Buffer.alloc(20, 1), Buffer.alloc(20, 2)]);
    databases.push(database);
    const fixture = recorded.find((row) => row.variant === 'clmm');
    if (!fixture) throw new Error('no CLMM fixture');
    const logs = fixture.logs;
    const at = logs.findIndex((line) => line.startsWith('Program data: ') && line.length > 200);
    const data = Buffer.from((logs[at] ?? '').slice('Program data: '.length), 'base64');
    // CLMM SwapEvent begins with its discriminator followed by the pool public key.
    const firstPool = base58(data.subarray(8, 40));
    const otherData = Buffer.from(data);
    otherData.fill(42, 8, 40);
    const secondPool = base58(otherData.subarray(8, 40));
    const combined = logs.flatMap((line, index) =>
      index === at ? [line, `Program data: ${otherData.toString('base64')}`] : [line],
    );
    const pools: PoolDirectory = new Map([
      [firstPool, { poolId: '1', decimals0: 9, decimals1: 6 }],
      [secondPool, { poolId: '2', decimals0: 9, decimals1: 6 }],
    ]);
    for (const pool of pools.keys()) {
      await startCheckpoint(database.indexer, { ...key, scope: pool });
      const extracted = extractSwaps({ key: pool, variant: 'clmm', token0: '' }, fixture.signature, {
        slot: fixture.slot,
        blockTime: fixture.blockTime,
        failed: false,
        logs: combined,
        inner: [],
      });
      expect(extracted.swaps).toHaveLength(1);
      const input = {
        db: database.indexer,
        chainNo: CHAIN_NO,
        pool,
        cursor: fixture.signature,
        directory: pools,
        swaps: extracted.swaps.map((event) => ({ ...event, blockHash, timeMs: 1_700_000_000_000 })),
      };
      await writeSolanaSwaps({ ...input, expect: 0n });
      await writeSolanaSwaps({ ...input, expect: 1n });
    }
    const { rows } = await sql<{
      pool: string;
    }>`SELECT pool_id::text AS pool FROM market.swaps ORDER BY pool_id`.execute(database.owner);
    expect(rows).toEqual([{ pool: '1' }, { pool: '2' }]);
  });

  it('writes the same swaps again as nothing: the checkpoint refuses the stale revision', async () => {
    const database = await open();
    await write(database, 0n, [swap(1)]);
    await expect(write(database, 0n, [swap(1)])).rejects.toBeInstanceOf(CasError);
    await write(database, 1n, [swap(1)]);
    const { rows } = await sql`SELECT 1 FROM market.swaps`.execute(database.owner);
    expect(rows).toHaveLength(1);
  });

  it('refuses a swap with no price before it writes anything', async () => {
    const database = await open();
    const bare = swap(2, { sqrtPrice: null, tick: null, liquidity: null });
    await expect(write(database, 0n, [swap(1), bare])).rejects.toThrow('swaps with no price');
    const { rows } = await sql`SELECT 1 FROM market.swaps`.execute(database.owner);
    expect(rows).toEqual([]);
  });

  it('refuses a swap of a pool with no row before it writes anything', async () => {
    const database = await open();
    await expect(write(database, 0n, [swap(1), swap(2, { pool: 'other' })])).rejects.toThrow('pools without a row');
    const { rows } = await sql`SELECT 1 FROM market.swaps`.execute(database.owner);
    expect(rows).toEqual([]);
  });
});
