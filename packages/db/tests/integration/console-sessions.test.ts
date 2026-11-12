import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { endSession, seedFirstMaintainer, touchSession } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const sha = (text: string) => createHash('sha256').update(text).digest();
const url = inject('databaseUrl');
const NOW = new Date('2026-11-09T12:00:00Z');
const LIMITS = { idleMs: 3_600_000, absoluteMs: 28_800_000 };
const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);

let database: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  database = await createTestDatabase(url);
  db = database.owner;
});
afterAll(() => database.drop());

async function open(token: string, started: Date, active: Date, removed = false) {
  const maintainer = await sql<{ id: string }>`
    INSERT INTO console.maintainers (name, login, role, removed_at)
    VALUES ('A', ${`${randomUUID()}@example.org`}, 'operator', ${removed ? NOW : null}) RETURNING id`.execute(db);
  const id = maintainer.rows[0]?.id;
  await sql`INSERT INTO console.sessions (maintainer_id, token_hash, device_hash, started_at, last_active_at)
    VALUES (${id}, ${sha(token)}, ${sha('device')}, ${started}, ${active})`.execute(db);
  return id;
}
const touch = (token: string, device = 'device') =>
  touchSession(db, { tokenHash: sha(token), deviceHash: sha(device) }, { now: NOW, ...LIMITS });

describe('console sessions', () => {
  it('opens a live session and marks it active', async () => {
    const id = await open('live', at(60_000), at(60_000));
    expect(await touch('live')).toMatchObject({ id, role: 'operator' });
    const { rows } = await sql<{ last_active_at: Date }>`
      SELECT last_active_at FROM console.sessions WHERE token_hash = ${sha('live')}`.execute(db);
    expect(rows[0]?.last_active_at).toEqual(NOW);
  });

  it('refuses another device, an unknown cookie, an idle or over-long session and a removed maintainer', async () => {
    await open('device', at(60_000), at(60_000));
    await open('idle', at(7_200_000), at(3_600_001));
    await open('old', at(28_800_001), at(60_000));
    await open('gone', at(60_000), at(60_000), true);
    expect(await touch('device', 'other')).toBeNull();
    expect(await touch('unknown')).toBeNull();
    expect(await touch('idle')).toBeNull();
    expect(await touch('old')).toBeNull();
    expect(await touch('gone')).toBeNull();
  });

  it('ends a session once', async () => {
    await open('ending', at(60_000), at(60_000));
    const found = await touch('ending');
    expect(await endSession(db, found?.sessionId ?? '', NOW)).toBe(true);
    expect(await endSession(db, found?.sessionId ?? '', NOW)).toBe(false);
    expect(await touch('ending')).toBeNull();
  });

  it('seeds the first maintainer only while none exists', async () => {
    const own = await createTestDatabase(url);
    try {
      expect(await seedFirstMaintainer(own.owner, 'first@example.org')).toBe(true);
      expect(await seedFirstMaintainer(own.owner, 'second@example.org')).toBe(false);
    } finally {
      await own.drop();
    }
  });
});
