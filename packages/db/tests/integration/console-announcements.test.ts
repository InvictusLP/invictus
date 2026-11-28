import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AnnouncementError, createAnnouncement, listAnnouncements, setAnnouncementPublished } from '../../src/index.ts';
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
const slides = [
  { title: 'One', body: 'First', link: null },
  { title: 'Two', body: 'Second', link: { label: 'Read', url: '/pools' } },
];

describe('announcements', () => {
  it('writes a draft with its slides in order, and a viewer may not', async () => {
    const operator = await actorOf('operator');
    await expect(createAnnouncement(db, await actorOf('viewer'), { releaseVersion: '1.0.0', slides })).rejects.toThrow(
      /role operator is required/,
    );
    const id = await createAnnouncement(db, operator, { releaseVersion: '1.0.0', slides });
    const { rows } = await sql<{ seq: number; title: string; link_url: string | null }>`
      SELECT seq, title, link_url FROM content.announcement_slides WHERE announcement_id = ${id} ORDER BY seq`.execute(
      db,
    );
    expect(rows).toEqual([
      { seq: 0, title: 'One', link_url: null },
      { seq: 1, title: 'Two', link_url: '/pools' },
    ]);
    expect((await listAnnouncements(db, 10)).find((row) => row.id === id)).toMatchObject({
      releaseVersion: '1.0.0',
      publishedAt: null,
      slides: 2,
    });
  });

  it('publishes a draft once, withdraws it back to a draft, and audits each', async () => {
    const operator = await actorOf('operator');
    const id = await createAnnouncement(db, operator, { releaseVersion: '1.1.0', slides });
    await setAnnouncementPublished(db, operator, { id, published: true });
    expect((await listAnnouncements(db, 10)).find((row) => row.id === id)?.publishedAt).toBeInstanceOf(Date);
    await expect(setAnnouncementPublished(db, operator, { id, published: true })).rejects.toBeInstanceOf(
      AnnouncementError,
    );
    await setAnnouncementPublished(db, operator, { id, published: false });
    expect((await listAnnouncements(db, 10)).find((row) => row.id === id)?.publishedAt).toBeNull();
    await expect(setAnnouncementPublished(db, operator, { id, published: false })).rejects.toMatchObject({
      code: 'state',
    });
    const { rows } = await sql<{ action: string }>`
      SELECT action FROM audit.log WHERE subject = ${id} ORDER BY id`.execute(db);
    expect(rows.map((row) => row.action)).toEqual([
      'announcement_create',
      'announcement_publish',
      'announcement_withdraw',
    ]);
  });

  it('refuses to publish a draft with no slide, and an unknown id is not_found', async () => {
    const operator = await actorOf('operator');
    const empty = await createAnnouncement(db, operator, { releaseVersion: '1.2.0', slides: [] });
    await expect(setAnnouncementPublished(db, operator, { id: empty, published: true })).rejects.toMatchObject({
      code: 'state',
    });
    await expect(setAnnouncementPublished(db, operator, { id: randomUUID(), published: true })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
