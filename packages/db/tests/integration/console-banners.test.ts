import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BannerError, createBanner, endBanner, listBanners } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const NOW = new Date('2026-11-12T12:00:00Z');
const HOUR = 3_600_000;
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
      INSERT INTO console.maintainers (name, login, role) VALUES ('B', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});
const info = {
  level: 'info',
  message: 'Scheduled work',
  link: null,
  startsAt: new Date(NOW.getTime() - HOUR),
  endsAt: null,
} as const;

describe('banners', () => {
  it('lets an operator schedule info, only an admin a critical one, with the link kept', async () => {
    const operator = await actorOf('operator');
    const admin = await actorOf('admin');
    await expect(createBanner(db, operator, { ...info, level: 'critical' })).rejects.toThrow(/role admin is required/);
    const id = await createBanner(db, operator, { ...info, link: { label: 'Status', url: '/status' } });
    await createBanner(db, admin, {
      ...info,
      level: 'critical',
      message: 'Maintenance',
      startsAt: new Date(NOW.getTime() - 1000),
    });
    const shown = await listBanners(db, NOW, 10);
    expect(shown.map((banner) => banner.message)).toEqual(['Maintenance', 'Scheduled work']);
    expect(shown.find((banner) => banner.id === id)?.link).toEqual({ label: 'Status', url: '/status' });
  });

  it('ends a banner once and the list no longer shows it; the audit holds the trail', async () => {
    const operator = await actorOf('operator');
    const id = await createBanner(db, operator, { ...info, message: 'Short' });
    await endBanner(db, operator, id, NOW);
    expect((await listBanners(db, new Date(NOW.getTime() + 1000), 10)).some((banner) => banner.id === id)).toBe(false);
    await expect(endBanner(db, operator, id, new Date(NOW.getTime() + 2000))).rejects.toBeInstanceOf(BannerError);
    const { rows } = await sql<{
      action: string;
    }>`SELECT action FROM audit.log WHERE subject = ${id} ORDER BY id`.execute(db);
    expect(rows.map((row) => row.action)).toEqual(['banner_create', 'banner_end']);
  });

  it('ends a scheduled banner that has not begun, and answers not_found for an unknown id', async () => {
    const operator = await actorOf('operator');
    const later = new Date(NOW.getTime() + HOUR);
    const id = await createBanner(db, operator, { ...info, message: 'Later', startsAt: later });
    await endBanner(db, operator, id, NOW);
    const { rows } = await sql<{
      starts_at: Date;
      ends_at: Date;
    }>`SELECT starts_at, ends_at FROM content.banners WHERE public_id = ${id}`.execute(db);
    expect(rows[0] && rows[0].ends_at > rows[0].starts_at).toBe(true);
    await expect(endBanner(db, operator, 'nope-nope', NOW)).rejects.toMatchObject({ code: 'not_found' });
  });
});
