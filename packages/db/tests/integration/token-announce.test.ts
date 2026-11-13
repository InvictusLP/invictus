import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { type NewPool, registerPools } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let db: TestDatabase;
const [a, b, c] = [1, 2, 3].map((n) => Buffer.alloc(32, n)) as [Buffer, Buffer, Buffer];
const pool = (ref: number, token0: Buffer, token1: Buffer, blockHash?: string): NewPool => ({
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
  ...(blockHash === undefined ? {} : { blockHash }),
  time: new Date('2026-01-01T00:00:00Z'),
});
const announce = { chain: 'solana:test', keyOf: (address: Buffer) => `k${address.subarray(0, 1).toString('hex')}` };
const outbox = async () =>
  (
    await sql<{ topic: string; key: string; payload: unknown }>`
      SELECT topic, key, payload FROM system.outbox ORDER BY id`.execute(db.owner)
  ).rows;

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

it('announces each token a registration inserts, once, with the block that showed it first', async () => {
  const indexer = db.as('indexer');
  await registerPools(indexer, 1, 'svm', [pool(10, a, b, '0xaaa'), pool(11, a, c, '0xbbb')], announce);
  const rows = await outbox();
  expect(rows.map((row) => row.key).sort()).toEqual(['solana:test/k01', 'solana:test/k02', 'solana:test/k03']);
  const first = rows.find((row) => row.key === 'solana:test/k01');
  expect(first).toMatchObject({
    topic: 'token.discovered',
    payload: {
      type: 'token.discovered',
      v: 1,
      chain: 'solana:test',
      token: 'k01',
      block: { number: 77, hash: '0xaaa' },
    },
  });
  // A replay, and a pool of tokens already stored, announce nothing.
  await registerPools(indexer, 1, 'svm', [pool(10, a, b, '0xaaa'), pool(12, b, c, '0xccc')], announce);
  expect(await outbox()).toHaveLength(3);
});

it('announces nothing without `announce`, and a token whose pool gave no block hash without one', async () => {
  const indexer = db.as('indexer');
  const [d, e] = [4, 5].map((n) => Buffer.alloc(32, n)) as [Buffer, Buffer];
  await registerPools(indexer, 1, 'svm', [pool(20, d, e, '0xddd')]);
  expect(await outbox()).toHaveLength(3);
  await registerPools(indexer, 1, 'svm', [pool(21, Buffer.alloc(32, 6), Buffer.alloc(32, 7))], announce);
  const rows = await outbox();
  expect(rows).toHaveLength(5);
  const last = rows[4]?.payload as { token: string; block: object };
  expect(last).toMatchObject({ token: 'k07', block: { number: 77 } });
  expect(last.block).not.toHaveProperty('hash');
});
