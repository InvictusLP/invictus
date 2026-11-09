import { base58, fromBase58, raydium } from '@invictus/protocols';
import { raydiumClmmPool } from '@invictus/protocols/tests';
import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { loadSolanaDeployments, type PoolRegistration, registerSolanaPools } from '../../src/chains/solana/register.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

const SOLANA = 8;
const POOL = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const clmm = raydium.raydiumPrograms.find((entry) => entry.variant === 'clmm')?.address ?? '';
const decoded = raydium.decodeClmmPool(raydiumClmmPool, clmm);
if (!decoded.ok) throw new Error('fixture does not decode');
const { tokenMint0, tokenMint1 } = decoded.pool;

const mint = (owner: string) => ({ owner, lamports: 1n, data: new Uint8Array(82) });
const read = (owners: readonly [string, string], at = POOL): PoolRegistration => ({
  address: at,
  pool: { owner: raydiumClmmPool.owner, lamports: 1n, data: raydiumClmmPool.data },
  mints: new Map([
    [tokenMint0, mint(owners[0])],
    [tokenMint1, mint(owners[1])],
  ]),
  slot: 466_547_986,
  observedAt: new Date('2026-11-08T00:00:00Z'),
});

describe('registering Solana pools from what was read', () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
  });

  async function seeded() {
    const database = await createTestDatabase(inject('databaseUrl'), []);
    databases.push(database);
    const program = Buffer.from(fromBase58(clmm) as Uint8Array);
    await database.owner.transaction().execute(async (trx) => {
      await sql`
        INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (${SOLANA}, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana', 'svm', 'Solana', 1, 1, 1000)`.execute(
        trx,
      );
      await sql`INSERT INTO dex.protocols (slug, name) VALUES ('raydium', 'Raydium')`.execute(trx);
      await sql`
        INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
        VALUES (2, 'clmm', 'svm', 'tick', 'account', 'nft', 'fixed', 'claimable', false)`.execute(trx);
      await sql`
        INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (${SOLANA}, 'svm', 3, 'raydium-clmm', 'test')`.execute(trx);
      await sql`
        INSERT INTO dex.contracts (deployment_id, role, vm, address) VALUES (3, 'program', 'svm', ${program})`.execute(
        trx,
      );
    });
    return database;
  }

  it('registers a pool with the standard of each mint, once however often', async () => {
    const database = await seeded();
    const deployments = await loadSolanaDeployments(database.indexer, SOLANA);
    expect([...deployments.keys()]).toEqual([clmm]);
    const pools = [read([TOKEN, TOKEN_2022])];
    expect(await registerSolanaPools(database.indexer, SOLANA, deployments, pools)).toEqual({
      registered: 1,
      refused: [],
    });
    expect(await registerSolanaPools(database.indexer, SOLANA, deployments, pools)).toEqual({
      registered: 0,
      refused: [],
    });
    const { rows } = await sql<{ standard: string; tick_spacing: number; fee_kind: string }>`
      SELECT t.standard, p.tick_spacing, p.fee_kind FROM market.pools p
      JOIN asset.tokens t ON t.token_id = p.token1_id`.execute(database.owner);
    expect(rows).toEqual([{ standard: 'spl_2022', tick_spacing: decoded.pool.tickSpacing, fee_kind: 'dynamic' }]);
  });

  it('refuses a pool whose mint belongs to another program or is absent, and writes nothing', async () => {
    const database = await seeded();
    const deployments = await loadSolanaDeployments(database.indexer, SOLANA);
    const absent = { ...read([TOKEN, TOKEN]), mints: new Map([[tokenMint0, mint(TOKEN)]]) };
    expect(
      await registerSolanaPools(database.indexer, SOLANA, deployments, [read([TOKEN, 'x'.repeat(32)]), absent]),
    ).toEqual({
      registered: 0,
      refused: [
        { pool: POOL, reason: 'unknown-mint-owner' },
        { pool: POOL, reason: 'unknown-mint-owner' },
      ],
    });
    const { rows } = await sql`SELECT 1 FROM market.pools`.execute(database.owner);
    expect(rows).toEqual([]);
  });

  it('stops when a token already stored has another standard than the pool names', async () => {
    const database = await seeded();
    const deployments = await loadSolanaDeployments(database.indexer, SOLANA);
    await registerSolanaPools(database.indexer, SOLANA, deployments, [read([TOKEN, TOKEN])]);
    const other = read([TOKEN_2022, TOKEN], base58(new Uint8Array(32).fill(8)));
    await expect(registerSolanaPools(database.indexer, SOLANA, deployments, [other])).rejects.toThrow(
      'does not match its registered standard',
    );
    const { rows } = await sql`SELECT 1 FROM market.pools`.execute(database.owner);
    expect(rows).toHaveLength(1);
  });
});
