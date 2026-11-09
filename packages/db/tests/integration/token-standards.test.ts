import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { type NewPool, registerPools } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let db: TestDatabase;
const address = Buffer.alloc(32, 1);
const pool: NewPool = {
  deploymentId: 1,
  variantId: 1,
  family: 'reserve',
  poolModel: 'account',
  ref: Buffer.alloc(32, 3),
  token0: address,
  token1: address,
  standard0: 'spl',
  standard1: 'spl',
  feePpb: '3000000',
  tickSpacing: null,
  binStep: null,
  hook: null,
  block: '1',
  time: new Date('2026-01-01T00:00:00Z'),
};

beforeAll(async () => {
  db = await createTestDatabase(inject('databaseUrl'));
  await sql`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
    VALUES (1, 'solana:test', 'test', 'svm', 'Test', 1, 1, 1000)`.execute(db.owner);
  await sql`
    INSERT INTO asset.tokens (chain_no, vm, standard, address) VALUES (1, 'svm', 'spl', ${address})`.execute(db.owner);
});
afterAll(async () => {
  await db?.drop();
});

it('accepts matching persisted standards and repeated addresses', async () => {
  await expect(registerPools(db.as('indexer'), 1, 'svm', [pool, pool])).resolves.toEqual({
    inserted: 0,
    unpairable: [0, 1],
  });
});

it('rejects persisted mismatches and rolls back other token insertions', async () => {
  const fresh = Buffer.alloc(32, 2);
  await expect(
    registerPools(db.as('indexer'), 1, 'svm', [
      {
        ...pool,
        token1: fresh,
        standard0: 'spl_2022',
        standard1: 'spl_2022',
      },
    ]),
  ).rejects.toThrow('a token does not match its registered standard');
  const rows = await sql<{ standard: string }>`SELECT standard FROM asset.tokens WHERE chain_no = 1`.execute(db.owner);
  expect(rows.rows).toEqual([{ standard: 'spl' }]);
});

it('rejects conflicting standards within a batch separately', async () => {
  await expect(
    registerPools(db.as('indexer'), 1, 'svm', [
      {
        ...pool,
        standard1: 'spl_2022',
      },
    ]),
  ).rejects.toThrow('a token has conflicting standards in the batch');
});
