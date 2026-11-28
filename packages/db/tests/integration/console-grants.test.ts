import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../index.ts';

// The console writes only the columns its flows need, and deletes nothing.
describe('console grants', () => {
  let database: TestDatabase;
  let owner: import('pg').Pool;
  let asConsole: import('pg').Pool;

  /** The SQLSTATE a statement fails with as the console role, or null when it succeeds; always rolled back. */
  const run = async (statement: string, ...values: unknown[]): Promise<string | null> => {
    const client = await asConsole.connect();
    try {
      await client.query('BEGIN');
      await client.query(statement, values);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };
  const maintainer = '01900000-0000-7000-8000-00000000c001';

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'));
    owner = database.pool({ max: 2 });
    asConsole = database.pool({ max: 2, options: '-c role=console' });
    await owner.query(
      `INSERT INTO console.maintainers (id, name, login, role) VALUES ($1, 'Root', 'root@example.test', 'admin')`,
      [maintainer],
    );
    await owner.query(
      `INSERT INTO console.passkeys (maintainer_id, credential_id, public_key) VALUES ($1, '\\x01', '\\x02')`,
      [maintainer],
    );
    await owner.query(
      `INSERT INTO console.sessions (maintainer_id, token_hash, device_hash) VALUES ($1, '\\x03', '\\x04')`,
      [maintainer],
    );
  }, 120_000);
  afterAll(async () => {
    await Promise.all([owner.end(), asConsole.end()]);
    await database.drop();
  });

  it('may add a maintainer, a passkey and a session by the columns a flow supplies', async () => {
    expect(
      await run(
        `INSERT INTO console.maintainers (name, login, role, added_by) VALUES ('Op', 'op@example.test', 'operator', $1)`,
        maintainer,
      ),
    ).toBeNull();
    expect(
      await run(
        `INSERT INTO console.passkeys (maintainer_id, credential_id, public_key) VALUES ($1, '\\x11', '\\x12')`,
        maintainer,
      ),
    ).toBeNull();
    expect(
      await run(
        `INSERT INTO console.sessions (maintainer_id, token_hash, device_hash) VALUES ($1, '\\x13', '\\x14')`,
        maintainer,
      ),
    ).toBeNull();
  });

  it('may change a role or remove a maintainer, count a passkey’s use, and touch or end a session', async () => {
    expect(await run(`UPDATE console.maintainers SET role = 'viewer', removed_at = now()`)).toBeNull();
    expect(await run(`UPDATE console.passkeys SET sign_count = sign_count + 1, removed_at = now()`)).toBeNull();
    expect(await run(`UPDATE console.sessions SET last_active_at = now(), ended_at = now()`)).toBeNull();
  });

  it('can never rewrite a login, a name, a key, a credential, a hash or a start, and never delete', async () => {
    for (const statement of [
      `UPDATE console.maintainers SET login = 'other@example.test'`,
      `UPDATE console.maintainers SET name = 'Other'`,
      `UPDATE console.maintainers SET added_by = id`,
      `UPDATE console.passkeys SET public_key = '\\x99'`,
      `UPDATE console.passkeys SET credential_id = '\\x98'`,
      `UPDATE console.passkeys SET maintainer_id = '${maintainer}'`,
      `UPDATE console.sessions SET token_hash = '\\x97'`,
      `UPDATE console.sessions SET device_hash = '\\x96'`,
      `UPDATE console.sessions SET maintainer_id = '${maintainer}'`,
      `UPDATE console.sessions SET started_at = now()`,
      `DELETE FROM console.maintainers`,
      `DELETE FROM console.passkeys`,
      `DELETE FROM console.sessions`,
    ])
      expect(await run(statement), statement).toBe('42501');
  });

  it('cannot insert an id or a timestamp the table makes itself', async () => {
    expect(
      await run(
        `INSERT INTO console.maintainers (id, name, login) VALUES ('01900000-0000-7000-8000-00000000c002', 'X', 'x@example.test')`,
      ),
    ).toBe('42501');
    expect(
      await run(
        `INSERT INTO console.sessions (maintainer_id, token_hash, device_hash, started_at) VALUES ($1, '\\x21', '\\x22', now())`,
        maintainer,
      ),
    ).toBe('42501');
  });
});
