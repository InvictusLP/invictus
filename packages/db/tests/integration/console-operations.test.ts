import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { listStuckOperations } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('stuck operations', () => {
  it('lists the old submitted and pending ones through the console role, and hides the account and the request', async () => {
    await sql
      .raw(`
INSERT INTO users.principals (id) VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
  VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'evm',
    decode('${'aa'.repeat(20)}', 'hex'), 'embedded', 'created');
INSERT INTO execution.operations (public_id, principal_id, wallet_id, kind, status, summary, request, updated_at) VALUES
  ('stuck-old-1', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'swap', 'pending', 's', '{}', now() - interval '2 hours'),
  ('stuck-new-1', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'swap', 'pending', 's', '{}', now()),
  ('done-old-01', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'swap', 'confirmed', 's', '{}', now() - interval '2 hours');`)
      .execute(db);
    const read = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return listStuckOperations(trx, new Date(Date.now() - 30 * 60_000), 10);
    });
    expect(read.map((row) => row.publicId)).toEqual(['stuck-old-1']);
    for (const column of ['principal_id', 'request', 'summary']) {
      await expect(
        db.transaction().execute(async (trx) => {
          await sql`SET LOCAL ROLE console`.execute(trx);
          await sql.raw(`SELECT ${column} FROM execution.operations`).execute(trx);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
