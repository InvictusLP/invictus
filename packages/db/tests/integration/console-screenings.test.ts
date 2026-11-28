import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { listScreeningHits } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('screening hits', () => {
  it('lists only matches, newest first, by keyset, as the console role', async () => {
    await sql
      .raw(`
INSERT INTO compliance.screenings (vm, address, purpose, matched, checked_at) VALUES
  ('evm', decode('${'01'.repeat(20)}', 'hex'), 'link', true, '2026-11-01T00:00:00Z'),
  ('evm', decode('${'02'.repeat(20)}', 'hex'), 'link', false, '2026-11-02T00:00:00Z'),
  ('evm', decode('${'03'.repeat(20)}', 'hex'), 'recipient', true, '2026-11-03T00:00:00Z');`)
      .execute(db);
    const read = (after: Parameters<typeof listScreeningHits>[1]['after'], limit: number) =>
      db.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE console`.execute(trx);
        return listScreeningHits(trx, { limit, after });
      });
    const first = await read(null, 1);
    expect(first.map((row) => [row.purpose, row.address.toString('hex')])).toEqual([['recipient', '03'.repeat(20)]]);
    const next = await read({ checkedAt: first[0]?.checkedAt as Date, id: first[0]?.id as string }, 10);
    expect(next.map((row) => row.address.toString('hex'))).toEqual(['01'.repeat(20)]);
  });
});
