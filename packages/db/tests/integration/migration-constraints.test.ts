import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createMigrator } from '../../src/index.ts';
import poolCardsTvlOrder from '../../src/migrations/0046_pool_cards_tvl_order.ts';
import { asMigrator } from '../../src/migrations/as-migrator.ts';
import { poolTracker } from '../index.ts';

const url = inject('databaseUrl');

describe('migration constraints', () => {
  const pools = poolTracker();
  const database = `constraints_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let db: Kysely<unknown>;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    db = new Kysely({
      dialect: new PostgresDialect({ pool: pools.open({ connectionString: testUrl.href, max: 1 }) }),
    });
    const migrator = createMigrator(db);
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    expect((await migrator.migrateTo(NO_MIGRATIONS)).error).toBeUndefined();
    const { rows } = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM pg_namespace WHERE nspname IN ('types', 'network', 'dex', 'asset')
    `.execute(db);
    expect(rows[0]?.count).toBe(0);
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
  }, 60_000);

  afterAll(async () => {
    await pools.close();
    if (admin) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  describe('data integrity', () => {
    beforeEach(async () => {
      await sql
        .raw(`
BEGIN;
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms) VALUES
  (1, 'eip155:1', 'evm-one', 'evm', 'EVM one', 1, 10, 1000),
  (2, 'solana:test', 'svm-one', 'svm', 'SVM one', 1, 10, 1000),
  (3, 'eip155:3', 'evm-two', 'evm', 'EVM two', 1, 10, 1000);
INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'test', 'Test');
INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind,
  fees_accrue) OVERRIDING SYSTEM VALUE VALUES
  (1, 1, 'evm', 'evm', 'reserve', 'contract', 'lp_token', 'fixed', 'in_reserves'),
  (2, 1, 'svm', 'svm', 'reserve', 'account', 'account', 'fixed', 'in_reserves');
INSERT INTO console.maintainers (id, name, tailnet_login) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Test maintainer', 'test');
INSERT INTO asset.tokens (token_id, chain_no, vm, standard, address) OVERRIDING SYSTEM VALUE VALUES
  (101, 1, 'evm', 'erc20', decode(repeat('01', 20), 'hex')),
  (102, 2, 'svm', 'spl', decode(repeat('01', 32), 'hex')),
  (103, 3, 'evm', 'erc20', decode(repeat('01', 20), 'hex')),
  (104, 1, 'evm', 'erc20', decode(repeat('02', 20), 'hex'));
INSERT INTO asset.supply_reviews (id, token_id, evidence, set_by) OVERRIDING SYSTEM VALUE VALUES
  (501, 101, 'Synthetic review', '00000000-0000-0000-0000-000000000001');
`)
        .execute(db);
    });

    afterEach(async () => {
      await sql`ROLLBACK`.execute(db);
    });

    it.each([
      [1, 'evm', 1, true],
      [2, 'svm', 2, true],
      [1, 'evm', 2, false],
      [2, 'svm', 1, false],
    ] as const)('deployment chain %i / VM %s / variant %i: allowed=%s', async (chain, vm, variant, allowed) => {
      const insert = sql`
        INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (${chain}, ${vm}, ${variant}, 'test', 'Synthetic source')
      `.execute(db);
      if (allowed) await insert;
      else await expect(insert).rejects.toMatchObject({ code: '23503' });
    });

    it.each([
      ['native', 'evm', true],
      ['native', 'svm', true],
      ['erc20', 'evm', true],
      ['erc20', 'svm', false],
      ['spl', 'evm', false],
      ['spl', 'svm', true],
      ['spl_2022', 'evm', false],
      ['spl_2022', 'svm', true],
    ] as const)('token standard %s on %s: allowed=%s', async (standard, vm, allowed) => {
      const address = standard === 'native' ? null : Buffer.alloc(vm === 'evm' ? 20 : 32, 3);
      const insert = sql`
        INSERT INTO asset.tokens (chain_no, vm, standard, address)
        VALUES (${vm === 'evm' ? 1 : 2}, ${vm}, ${standard}, ${address})
      `.execute(db);
      if (allowed) await insert;
      else await expect(insert).rejects.toMatchObject({ code: '23514' });
    });

    it.each([
      [null, null, true],
      [100, null, true],
      [100, 0, true],
      [100, 80, true],
      [100, 100, true],
      [100, 101, false],
      [null, 0, false],
      [null, 80, false],
    ] as const)('price total %s / circulating %s: allowed=%s', async (total, circulating, allowed) => {
      const insert = sql`
        INSERT INTO asset.prices (token_id, state, total_supply, circulating_supply, review_id, supply_source,
          observed_at)
        VALUES (101, 'unavailable', ${total}, ${circulating}, ${circulating === null ? null : 501},
          ${total === null ? null : 'erc20_total_supply'}, now())
      `.execute(db);
      if (allowed) await insert;
      else await expect(insert).rejects.toMatchObject({ code: '23514' });
    });

    it.each([
      [101, null, null, null],
      [101, 80, 501, null],
      [101, 80, null, '23514'],
      [101, null, 501, '23514'],
      [101, 80, 999, '23503'],
      [104, 80, 501, '23503'],
      [102, 80, 501, '23503'],
    ] as const)('price token %i / circulating %s / review %s: error=%s', async (token, circulating, review, error) => {
      const insert = sql`
        INSERT INTO asset.prices (token_id, state, total_supply, circulating_supply, review_id, supply_source,
          observed_at)
        VALUES (${token}, 'unavailable', 100, ${circulating}, ${review},
          ${token === 102 ? 'spl_mint_supply' : 'erc20_total_supply'}, now())
      `.execute(db);
      if (error === null) await insert;
      else await expect(insert).rejects.toMatchObject({ code: error });
    });

    it.each([
      [101, 1, true],
      [101, 2, false],
      [101, 3, false],
      [null, 1, true],
      [null, 2, true],
      [null, 99, false],
    ] as const)('exclusion token %s / chain %i: allowed=%s', async (token, chain, allowed) => {
      const insert = sql`
        INSERT INTO asset.supply_exclusions (token_id, chain_no, address, kind, source, evidence, set_by)
        VALUES (${token}, ${chain}, ${Buffer.alloc(chain === 2 ? 32 : 20, 4)}, 'burn', 'Test', 'Synthetic evidence',
          '00000000-0000-0000-0000-000000000001')
      `.execute(db);
      if (allowed) await insert;
      else await expect(insert).rejects.toMatchObject({ code: '23503' });
    });

    it.each([
      [101, 501, true],
      [104, 501, false],
      [102, 501, false],
      [101, 999, false],
      [101, null, true],
    ] as const)('snapshot token %i / review %s: allowed=%s', async (token, review, allowed) => {
      const insert = sql`
        INSERT INTO asset.supply_snapshots (token_id, observed_at, block_number, total_supply, excluded,
          circulating, review_id, method)
        VALUES (${token}, now(), 1, 100, ${review === null ? null : 20}, ${review === null ? null : 80}, ${review},
          ${token === 102 ? 'spl_mint_supply' : 'erc20_total_supply'})
      `.execute(db);
      if (allowed) await insert;
      else await expect(insert).rejects.toMatchObject({ code: '23503' });
    });
  });

  it('bounds concurrent index locks and restores the connection settings on success and failure', async () => {
    await sql`SET lock_timeout = '3s'`.execute(db);
    const settings = () =>
      sql<{ role: string; timeout: string }>`
        SELECT current_user AS role, current_setting('lock_timeout') AS timeout
      `.execute(db);
    const original = await settings();
    await poolCardsTvlOrder.down(db);
    expect((await settings()).rows).toEqual(original.rows);

    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const blocker = new pg.Client({ connectionString: testUrl.href });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE market.pool_cards IN ACCESS EXCLUSIVE MODE');
      const started = performance.now();
      await expect(poolCardsTvlOrder.up(db)).rejects.toMatchObject({ code: '55P03' });
      expect(performance.now() - started).toBeGreaterThanOrEqual(9_000);
      expect((await settings()).rows).toEqual(original.rows);
    } finally {
      await blocker.query('ROLLBACK');
      await blocker.end();
      await poolCardsTvlOrder.up(db);
    }
    expect((await settings()).rows).toEqual(original.rows);
  });

  it.each([false, true])('sets the migration lock timeout locally (rollback=%s)', async (rollback) => {
    await sql`SET lock_timeout = '3s'`.execute(db);
    const original = await sql<{ role: string }>`SELECT current_user AS role`.execute(db);
    const abort = new Error('Test rollback');
    const transaction = db.transaction().execute(async (trx) => {
      await asMigrator(
        trx,
        `CREATE TEMP TABLE migration_settings AS
        SELECT current_user AS role, current_setting('lock_timeout') AS timeout;`,
      );
      const settings = await sql<{ role: string; timeout: string }>`SELECT * FROM migration_settings`.execute(trx);
      expect(settings.rows).toEqual([{ role: 'migrator', timeout: '10s' }]);
      const restored = await sql<{ role: string }>`SELECT current_user AS role`.execute(trx);
      expect(restored.rows).toEqual(original.rows);
      if (rollback) throw abort;
      await sql`DROP TABLE migration_settings`.execute(trx);
    });
    if (rollback) await expect(transaction).rejects.toBe(abort);
    else await transaction;
    const timeout = await sql<{ lock_timeout: string }>`SHOW lock_timeout`.execute(db);
    expect(timeout.rows).toEqual([{ lock_timeout: '3s' }]);
  });
});
