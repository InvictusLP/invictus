import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readOverviewCounts } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const NOW = new Date('2026-11-12T12:00:00Z');
let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('overview counts', () => {
  it('counts zero on an empty system as a measured zero', async () => {
    expect(await readOverviewCounts(db, NOW)).toEqual({
      openSuspensions: 0,
      uncheckedHooks: 0,
      activeInvitations: 0,
      activeBans: 0,
      activeBanners: 0,
    });
  });

  it('counts only what waits: undecided, unrevoked, unexpired, in force', async () => {
    const maintainer =
      (
        await sql<{ id: string }>`
        INSERT INTO console.maintainers (name, login, role) VALUES ('O', ${`${randomUUID()}@example.org`}, 'admin') RETURNING id`.execute(
          db,
        )
      ).rows[0]?.id ?? '';
    const principal = (await sql<{ id: string }>`INSERT INTO users.principals DEFAULT VALUES RETURNING id`.execute(db))
      .rows[0]?.id;
    await sql`INSERT INTO compliance.suspensions (principal_id, reason) VALUES (${principal}, 'hit')`.execute(db);
    const sha = (text: string) => createHash('sha256').update(text).digest();
    await sql`
      INSERT INTO users.invitations (code_hash, created_by, expires_at) VALUES
        (${sha('a')}, ${maintainer}, '2030-01-01'), (${sha('b')}, ${maintainer}, '2020-01-01')`.execute(db);
    await sql`
      INSERT INTO users.invitations (code_hash, created_by, expires_at, revoked_at)
      VALUES (${sha('c')}, ${maintainer}, '2030-01-01', now())`.execute(db);
    await sql`
      INSERT INTO users.access_rules (effect, subject_kind, subject, created_by) VALUES
        ('ban', 'identity', 'x', ${maintainer}), ('allow', 'identity', 'y', ${maintainer})`.execute(db);
    await sql`
      INSERT INTO content.banners (level, message, starts_at, ends_at) VALUES
        ('info', 'now', '2026-11-12T00:00:00Z', NULL), ('info', 'later', '2026-11-13T00:00:00Z', NULL),
        ('info', 'over', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z')`.execute(db);
    expect(await readOverviewCounts(db, NOW)).toMatchObject({
      openSuspensions: 1,
      activeInvitations: 1,
      activeBans: 1,
      activeBanners: 1,
    });
  });
});
