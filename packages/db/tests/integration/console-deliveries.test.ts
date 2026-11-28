import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readDeliveryBacklog } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('delivery backlog', () => {
  it('counts pending and failed by reason through the console role, and hides the message and the account', async () => {
    await sql
      .raw(`
INSERT INTO users.principals (id) VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO alert.notifications (id, principal_id, kind, title)
  SELECT uuidv7(), '11111111-1111-4111-8111-111111111111', 'info', 't' FROM generate_series(1, 4);`)
      .execute(db);
    const { rows: notes } = await sql<{ id: string }>`SELECT id FROM alert.notifications ORDER BY id`.execute(db);
    const statuses = ['pending', 'pending', 'failed', 'acked'] as const;
    for (const [i, status] of statuses.entries()) {
      await sql`
        INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, error)
        VALUES ('11111111-1111-4111-8111-111111111111', ${notes[i]?.id ?? null}, 'telegram', ${status},
          ${status === 'failed' ? 'bot blocked' : null})`.execute(db);
    }
    const read = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return readDeliveryBacklog(trx, 5);
    });
    expect(read).toEqual([
      {
        channel: 'telegram',
        pending: 2,
        oldestPendingAt: expect.any(Date),
        failed: [{ reason: 'bot blocked', count: 1 }],
      },
    ]);
    for (const column of ['principal_id', 'message', 'notification_id']) {
      await expect(
        db.transaction().execute(async (trx) => {
          await sql`SET LOCAL ROLE console`.execute(trx);
          await sql.raw(`SELECT ${column} FROM alert.deliveries`).execute(trx);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
