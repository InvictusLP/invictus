import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readSignups } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('sign-ups', () => {
  it('counts per UTC day with zero days present and by status, through the console role, naming no one', async () => {
    await sql
      .raw(`
INSERT INTO users.principals (created_at, status) VALUES
  ('2026-11-09T23:59:59Z', 'active'), ('2026-11-10T00:00:00Z', 'active'), ('2026-11-10T12:00:00Z', 'suspended'),
  ('2026-11-12T00:00:00Z', 'active'), ('2026-10-01T00:00:00Z', 'closed');`)
      .execute(db);
    const read = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return readSignups(trx, new Date('2026-11-12T08:00:00Z'), 4);
    });
    expect(read.perDay).toEqual([
      { day: '2026-11-09', count: 1 },
      { day: '2026-11-10', count: 2 },
      { day: '2026-11-11', count: 0 },
      { day: '2026-11-12', count: 1 },
    ]);
    expect(read.byStatus).toEqual([
      { status: 'active', count: 3 },
      { status: 'closed', count: 1 },
      { status: 'suspended', count: 1 },
    ]);
    for (const column of ['id', 'public_id', 'privy_user_id', 'username']) {
      await expect(
        db.transaction().execute(async (trx) => {
          await sql`SET LOCAL ROLE console`.execute(trx);
          await sql.raw(`SELECT ${column} FROM users.principals`).execute(trx);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
