import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { type NewPool, registerPools } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let db: TestDatabase;
const token = (n: number) => Buffer.alloc(32, n);
const pool = (ref: number, token0: Buffer, token1: Buffer): NewPool => ({
  deploymentId: 1,
  variantId: 1,
  family: 'reserve',
  poolModel: 'account',
  ref: Buffer.alloc(32, ref),
  token0,
  token1,
  standard0: 'spl',
  standard1: 'spl',
  feePpb: '3000000',
  tickSpacing: null,
  binStep: null,
  hook: null,
  block: '77',
  time: new Date('2026-01-01T00:00:00Z'),
});

beforeAll(async () => {
  db = await createTestDatabase(inject('databaseUrl'));
  await sql`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
    VALUES (1, 'solana:test', 'test', 'svm', 'Test', 1, 1, 1000)`.execute(db.owner);
  await sql`INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test')`.execute(db.owner);
  await sql`
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
    SELECT protocol_id, 'v2', 'svm', 'reserve', 'account', 'lp_token', 'fixed', 'in_reserves' FROM dex.protocols
    WHERE slug = 'test'`.execute(db.owner);
  await sql`
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
    SELECT 1, 'svm', variant_id, 'test', 'test' FROM dex.variants WHERE slug = 'v2'`.execute(db.owner);
});
afterAll(async () => {
  await db?.drop();
});

it('stores the curve of a pool on the stable curve, and only a reserve pool may have one', async () => {
  await registerPools(db.as('indexer'), 1, 'svm', [
    { ...pool(30, token(8), token(9)), curve: 'stable' },
    pool(31, token(9), token(7)),
  ]);
  const { rows } = await sql<{ curve: string | null }>`
    SELECT curve FROM market.pools ORDER BY pool_id`.execute(db.owner);
  expect(rows.map((row) => row.curve)).toEqual(['stable', null]);
  await expect(
    sql`UPDATE market.pools SET curve = 'stable', family = 'tick', tick_spacing = 60 WHERE curve IS NULL`.execute(
      db.owner,
    ),
  ).rejects.toThrow();
  await expect(sql`UPDATE market.pools SET curve = 'weird'`.execute(db.owner)).rejects.toThrow();
});
