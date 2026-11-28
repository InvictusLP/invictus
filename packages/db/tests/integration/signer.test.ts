import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator } from '../../src/index.ts';
import { poolTracker } from '../index.ts';

// The signer reads what it needs to build a leg and writes only the signed attempt and the status of a step.
const url = inject('databaseUrl');

describe('signer role', () => {
  const pools = poolTracker();
  const database = `signer_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let pool: pg.Pool;

  /** The SQLSTATE a statement fails with as the signer, or null when it succeeds; always rolled back. */
  const asSigner = async (statement: string): Promise<string | null> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE signer');
      await c.query(statement);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    pool = pools.open({ connectionString: testUrl.href, max: 2 });
    const db = new Kysely<unknown>({
      dialect: new PostgresDialect({ pool: pools.open({ connectionString: testUrl.href, max: 1 }) }),
    });
    const migrator = createMigrator(db);
    expect((await migrator.migrateTo('0038_signer_role')).error).toBeUndefined();
    const constraints = () =>
      pool.query<{ conname: string; convalidated: boolean }>(
        `SELECT conname, convalidated FROM pg_constraint
         WHERE conrelid = 'execution.operations'::regclass
           AND conname IN ('operations_signer_check', 'operations_review_version_check', 'operations_recover_of_fkey')
         ORDER BY conname`,
      );
    const pending = (await constraints()).rows;
    expect(pending).toEqual([
      { conname: 'operations_recover_of_fkey', convalidated: false },
      { conname: 'operations_review_version_check', convalidated: false },
      { conname: 'operations_signer_check', convalidated: false },
    ]);
    // A second connection can write after 0038 returns: its table lock has been released.
    await pool.query(`SET lock_timeout = '1s'`);
    await pool.query('UPDATE execution.operations SET review_version = review_version');
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    expect((await constraints()).rows).toEqual(pending.map((row) => ({ ...row, convalidated: true })));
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

  it('holds a write privilege on the signed attempt and the step status, and nowhere else', async () => {
    const { rows } = await pool.query<{ table: string }>(
      `SELECT n.nspname || '.' || c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
         AND (has_any_column_privilege('signer', c.oid, 'INSERT') OR has_any_column_privilege('signer', c.oid, 'UPDATE')
           OR has_table_privilege('signer', c.oid, 'DELETE') OR has_table_privilege('signer', c.oid, 'TRUNCATE'))
       ORDER BY 1`,
    );
    expect(rows.map((r) => r.table)).toEqual(['execution.attempts', 'execution.steps']);
  });

  it('may change a step only by its status, and never delete', async () => {
    const columns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'execution' AND table_name = 'steps'
         AND has_column_privilege('signer', 'execution.steps', column_name, 'UPDATE')`,
    );
    expect(columns.rows.map((r) => r.column_name)).toEqual(['status']);
    expect(await asSigner('DELETE FROM execution.steps')).toBe('42501');
    expect(await asSigner("UPDATE execution.steps SET call = '{}'")).toBe('42501');
  });

  it('reads no account, session, identity or consent', async () => {
    for (const table of ['users.principals', 'users.identities', 'users.sessions', 'users.consents', 'audit.log']) {
      expect(await asSigner(`SELECT 1 FROM ${table}`), table).toBe('42501');
    }
  });

  it('cannot alter an operation or a wallet, and can read them', async () => {
    expect(await asSigner('SELECT 1 FROM execution.operations')).toBeNull();
    expect(await asSigner('SELECT 1 FROM wallet.wallets')).toBeNull();
    expect(await asSigner("UPDATE execution.operations SET status = 'confirmed'")).toBe('42501');
    expect(await asSigner('DELETE FROM wallet.wallets')).toBe('42501');
  });

  it('gives every other app role no reach into the signer’s rights', async () => {
    const { rows } = await pool.query<{ role: string }>(
      `SELECT r AS role FROM unnest(ARRAY['api', 'worker', 'indexer', 'console', 'readonly']) AS r
       WHERE pg_has_role(r, 'signer', 'USAGE')`,
    );
    expect(rows).toEqual([]);
  });
});
