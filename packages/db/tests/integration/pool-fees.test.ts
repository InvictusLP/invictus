import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { type NewPool, readPoolFeeTargets, registerPools, writePoolFees } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let db: TestDatabase;
const word = (n: number) => Buffer.alloc(20, n);
const pool = (ref: number, token0: number, token1: number, over: Partial<NewPool> = {}): NewPool => ({
  deploymentId: 1,
  variantId: 1,
  family: 'reserve',
  poolModel: 'contract',
  ref: word(ref),
  token0: word(token0),
  token1: word(token1),
  standard0: 'erc20',
  standard1: 'erc20',
  feePpb: null,
  tickSpacing: null,
  binStep: null,
  hook: null,
  block: '1',
  time: new Date('2026-01-01T00:00:00Z'),
  ...over,
});
const long = new Date('2026-01-02T00:00:00Z');
const NEVER = new Date('2000-01-01T00:00:00Z');

beforeAll(async () => {
  db = await createTestDatabase(inject('databaseUrl'));
  await sql`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
    VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 1, 1000)`.execute(db.owner);
  await sql`INSERT INTO dex.protocols (slug, name) VALUES ('aerodrome', 'Aerodrome'), ('uniswap', 'Uniswap')`.execute(
    db.owner,
  );
  await sql`
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
    SELECT protocol_id, 'v2', 'evm', 'reserve', 'contract', 'lp_token', 'fixed', 'in_reserves' FROM dex.protocols`.execute(
    db.owner,
  );
  await sql`
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
    SELECT 1, 'evm', variant_id, 'main', 'test' FROM dex.variants ORDER BY variant_id`.execute(db.owner);
  await sql`
    INSERT INTO dex.contracts (deployment_id, role, vm, address)
    SELECT deployment_id, 'factory', 'evm', decode(repeat('f1', 20), 'hex') FROM dex.deployments`.execute(db.owner);
  const indexer = db.as('indexer');
  // Aerodrome (variant 1): a volatile and a stable pool with no fee; Uniswap (variant 2): one with a fixed fee.
  await registerPools(indexer, 1, 'evm', [
    pool(10, 1, 2),
    pool(11, 3, 4, { curve: 'stable' }),
    pool(12, 5, 6, { deploymentId: 2, variantId: 2, feePpb: '3000000' }),
  ]);
});
afterAll(async () => {
  await db?.drop();
});

it('lists the Aerodrome pools with no fee of their own, with the factory and the curve to ask', async () => {
  const targets = await readPoolFeeTargets(db.as('worker'), 'eip155:8453', 'aerodrome', '0', NEVER, 10);
  expect(targets).toEqual([
    { pool_id: '1', factory: 'f1'.repeat(20), pool: '0a'.repeat(20), stable: false },
    { pool_id: '2', factory: 'f1'.repeat(20), pool: '0b'.repeat(20), stable: true },
  ]);
  expect(await readPoolFeeTargets(db.as('worker'), 'eip155:8453', 'aerodrome', '1', NEVER, 10)).toHaveLength(1);
  expect(await readPoolFeeTargets(db.as('worker'), 'eip155:8453', 'uniswap', '0', NEVER, 10)).toEqual([]);
});

it('stores a fee, keeps the newer observation, and asks again only once it is stale', async () => {
  const worker = db.as('worker');
  await writePoolFees(worker, [{ poolId: '1', feePpb: '3000000' }], long);
  await writePoolFees(worker, [{ poolId: '1', feePpb: '9999999' }], new Date('2026-01-01T00:00:00Z'));
  const stored = await sql<{ fee_ppb: string }>`SELECT fee_ppb::text FROM market.pool_fees WHERE pool_id = 1`.execute(
    db.owner,
  );
  expect(stored.rows[0]?.fee_ppb).toBe('3000000');
  const due = (staleBefore: Date) => readPoolFeeTargets(worker, 'eip155:8453', 'aerodrome', '0', staleBefore, 10);
  expect((await due(new Date('2026-01-01T12:00:00Z'))).map((t) => t.pool_id)).toEqual(['2']);
  expect((await due(new Date('2026-01-03T00:00:00Z'))).map((t) => t.pool_id)).toEqual(['1', '2']);
  await writePoolFees(worker, [], long);
});

it('lets the api read a fee and no role but the worker write one', async () => {
  const stored = await db
    .as('api')
    .selectFrom('market.pool_fees' as never)
    .selectAll()
    .execute();
  expect(stored).toHaveLength(1);
  await expect(
    sql`INSERT INTO market.pool_fees (pool_id, fee_ppb, observed_at) VALUES (2, 1, now())`.execute(db.as('indexer')),
  ).rejects.toThrow();
});
