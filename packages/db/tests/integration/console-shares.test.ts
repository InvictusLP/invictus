import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { listShares, revokeShare, ShareError } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

const actorOf = async (role: string) => ({
  actorId:
    (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('A', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});

describe('shares', () => {
  const asConsole = <T>(run: (trx: typeof db) => Promise<T>) =>
    db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return run(trx);
    });

  it('lists links without the card or owner, revokes once as an operator, and audits the reason', async () => {
    await sql
      .raw(`
INSERT INTO users.principals (id) VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO social.shares (public_id, principal_id, kind, subject, card, created_at) VALUES
  ('share-aaaa-0001', '11111111-1111-4111-8111-111111111111', 'position', 's', '{"secret":1}', '2026-11-01T00:00:00Z'),
  ('share-bbbb-0002', '11111111-1111-4111-8111-111111111111', 'period', 's', '{}', '2026-11-02T00:00:00Z');`)
      .execute(db);
    const live = await asConsole((trx) => listShares(trx, { live: true, limit: 10, after: null }));
    expect(live.map((row) => row.publicId)).toEqual(['share-bbbb-0002', 'share-aaaa-0001']);
    for (const column of ['card', 'principal_id', 'subject']) {
      await expect(asConsole((trx) => sql.raw(`SELECT ${column} FROM social.shares`).execute(trx))).rejects.toThrow(
        /permission denied/,
      );
    }
    const viewer = await actorOf('viewer');
    await expect(revokeShare(db, viewer, { publicId: 'share-aaaa-0001', reason: 'shows a name' })).rejects.toThrow(
      /role operator is required/,
    );
    const operator = await actorOf('operator');
    await revokeShare(db, operator, { publicId: 'share-aaaa-0001', reason: 'shows a name' });
    await expect(revokeShare(db, operator, { publicId: 'share-aaaa-0001', reason: 'again' })).rejects.toMatchObject({
      code: 'revoked',
    });
    await expect(revokeShare(db, operator, { publicId: 'share-zzzz-0000', reason: 'none' })).rejects.toBeInstanceOf(
      ShareError,
    );
    const after = await asConsole((trx) => listShares(trx, { live: true, limit: 10, after: null }));
    expect(after.map((row) => row.publicId)).toEqual(['share-bbbb-0002']);
    const { rows } = await sql<{ details: { reason: string } }>`
      SELECT details FROM audit.log WHERE action = 'share_revoke'`.execute(db);
    expect(rows).toEqual([{ details: { reason: 'shows a name' } }]);
  });

  it('cannot change anything but revoked_at, nor restore a link', async () => {
    await expect(asConsole((trx) => sql`UPDATE social.shares SET kind = 'period'`.execute(trx))).rejects.toThrow(
      /permission denied/,
    );
    await expect(asConsole((trx) => sql`UPDATE social.shares SET revoked_at = NULL`.execute(trx))).rejects.toThrow(
      /row-level security/,
    );
    const revoked = await asConsole((trx) => listShares(trx, { live: false, limit: 10, after: null }));
    expect(revoked.find((row) => row.publicId === 'share-aaaa-0001')?.revokedAt).not.toBeNull();
  });
});
