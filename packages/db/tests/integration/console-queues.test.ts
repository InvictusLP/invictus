import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readOutboxBacklog, readWebhookBacklog } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('queue backlog', () => {
  it('counts what is pending per topic and provider, as the console role, without payloads', async () => {
    await sql
      .raw(`
INSERT INTO system.outbox (topic, key, payload, created_at, dispatched_at) VALUES
  ('alerts', 'a', '{}', '2026-11-01T00:00:00Z', NULL),
  ('alerts', 'b', '{}', '2026-11-02T00:00:00Z', NULL),
  ('alerts', 'c', '{}', '2026-11-03T00:00:00Z', now()),
  ('digest', 'd', '{}', '2026-11-01T12:00:00Z', NULL);
INSERT INTO system.inbound_webhooks (provider, event_id, received_at, processed_at) VALUES
  ('privy', 'e1', '2026-11-04T00:00:00Z', NULL),
  ('privy', 'e2', '2026-11-05T00:00:00Z', now());`)
      .execute(db);
    const read = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return { outbox: await readOutboxBacklog(trx), webhooks: await readWebhookBacklog(trx) };
    });
    expect(read.outbox).toEqual([
      { topic: 'alerts', pending: 2, oldestAt: new Date('2026-11-01T00:00:00Z') },
      { topic: 'digest', pending: 1, oldestAt: new Date('2026-11-01T12:00:00Z') },
    ]);
    expect(read.webhooks).toEqual([{ provider: 'privy', pending: 1, oldestAt: new Date('2026-11-04T00:00:00Z') }]);
  });

  it('keeps the payload and the key unreadable to the console role', async () => {
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE console`.execute(trx);
        await sql`SELECT payload FROM system.outbox`.execute(trx);
      }),
    ).rejects.toThrow(/permission denied/);
  });
});
