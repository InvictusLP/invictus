import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { countTelegramLinks, readDeliveryBacklog } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('delivery backlog', () => {
  it('counts pending and failed in the window by reason through the console role, and hides the message and the account', async () => {
    await sql
      .raw(`
INSERT INTO users.principals (id) VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO alert.notifications (id, principal_id, kind, title)
  SELECT uuidv7(), '11111111-1111-4111-8111-111111111111', 'info', 't' FROM generate_series(1, 5);`)
      .execute(db);
    const { rows: notes } = await sql<{ id: string }>`SELECT id FROM alert.notifications ORDER BY id`.execute(db);
    // [status, error, acked_at]: two pending, one failed inside the window, one failed before it, one acked.
    const rows = [
      ['pending', null, null],
      ['pending', null, null],
      ['failed', 'bot blocked', new Date('2026-11-29T09:00:00Z')],
      ['failed', 'chat gone', new Date('2026-11-27T09:00:00Z')],
      ['acked', null, new Date('2026-11-29T09:00:00Z')],
    ] as const;
    for (const [i, [status, error, ackedAt]] of rows.entries()) {
      await sql`
        INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, error, acked_at)
        VALUES ('11111111-1111-4111-8111-111111111111', ${notes[i]?.id ?? null}, 'telegram', ${status}, ${error},
          ${ackedAt})`.execute(db);
    }
    const read = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return readDeliveryBacklog(trx, 5, new Date('2026-11-28T00:00:00Z'));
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

  it('counts the live telegram links through the console role, and no identity is readable', async () => {
    await sql
      .raw(`
INSERT INTO users.identities (principal_id, provider, subject, chat_id_encrypted, unlinked_at) VALUES
  ('11111111-1111-4111-8111-111111111111', 'telegram', 'tg-1', '\\x01', NULL),
  ('11111111-1111-4111-8111-111111111111', 'telegram', 'tg-2', '\\x02', now()),
  ('11111111-1111-4111-8111-111111111111', 'google', 'g-1', NULL, NULL);`)
      .execute(db);
    const linked = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return countTelegramLinks(trx);
    });
    expect(linked).toBe(1);
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE console`.execute(trx);
        await sql`SELECT subject FROM users.identities`.execute(trx);
      }),
    ).rejects.toThrow(/permission denied/);
  });
});
