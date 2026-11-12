import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  addPasskey,
  advanceSignCount,
  endSession,
  findPasskey,
  listPasskeyIds,
  openConsoleSession,
  readMaintainer,
  requireRole,
  seedFirstMaintainer,
  touchSession,
} from '../../src/index.ts';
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

describe('console passkeys', () => {
  const login = `${randomUUID()}@example.org`;
  const credentialId = Buffer.from(randomUUID());
  it('stores a passkey once, finds it with its maintainer and refuses a replayed counter', async () => {
    const { rows } = await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('P', ${login}, 'admin') RETURNING id`.execute(db);
    const maintainerId = rows[0]?.id ?? '';
    expect(await readMaintainer(db, login)).toEqual({ id: maintainerId, name: 'P', passkeys: 0 });
    const key = { maintainerId, credentialId, publicKey: Buffer.from('key'), signCount: 0n };
    expect(await addPasskey(db, key)).toBe(true);
    expect(await addPasskey(db, key)).toBe(false);
    expect((await readMaintainer(db, login))?.passkeys).toBe(1);
    const found = await findPasskey(db, credentialId);
    expect(found).toMatchObject({ maintainerId, role: 'admin', signCount: 0n });
    const id = found?.passkeyId ?? '';
    expect(await advanceSignCount(db, id, 0n)).toBe(true); // an authenticator that never counts
    expect(await advanceSignCount(db, id, 5n)).toBe(true);
    expect(await advanceSignCount(db, id, 5n)).toBe(false);
    expect(await advanceSignCount(db, id, 3n)).toBe(false);
    expect(await advanceSignCount(db, id, 0n)).toBe(false); // a counter that fell back to 0
  });

  it('opens a session with its sign-in audit record', async () => {
    const maintainerId = (await readMaintainer(db, login))?.id ?? '';
    const sessionId = await openConsoleSession(db, {
      maintainerId,
      tokenHash: sha('fresh'),
      deviceHash: sha('device'),
      now: NOW,
      ip: '203.0.113.9',
      method: 'passkey',
    });
    const { rows } = await sql<{ action: string; subject: string; actor_kind: string }>`
      SELECT action, subject, actor_kind FROM audit.log WHERE actor_id = ${maintainerId}`.execute(db);
    expect(rows).toEqual([{ action: 'sign_in', subject: sessionId, actor_kind: 'maintainer' }]);
    expect(await touch('fresh')).toMatchObject({ id: maintainerId });
  });
});

describe('console roles at the data layer', () => {
  const add = async (role: string, removed = false) =>
    (
      await sql<{ id: string }>`
        INSERT INTO console.maintainers (name, login, role, removed_at)
        VALUES ('R', ${`${randomUUID()}@example.org`}, ${role}, ${removed ? NOW : null}) RETURNING id`.execute(db)
    ).rows[0]?.id ?? '';

  it('lets a role do what it and the roles under it may', async () => {
    const [viewer, operator, admin] = [await add('viewer'), await add('operator'), await add('admin')];
    await expect(requireRole(db, viewer as string, 'viewer')).resolves.toBeUndefined();
    await expect(requireRole(db, operator as string, 'operator')).resolves.toBeUndefined();
    await expect(requireRole(db, admin as string, 'operator')).resolves.toBeUndefined();
    await expect(requireRole(db, admin as string, 'admin')).resolves.toBeUndefined();
  });

  it('refuses a lower role, a removed maintainer and an unknown one', async () => {
    await expect(requireRole(db, await add('viewer'), 'operator')).rejects.toThrow(/role operator is required/);
    await expect(requireRole(db, await add('operator'), 'admin')).rejects.toThrow(/role admin is required/);
    await expect(requireRole(db, await add('admin', true), 'viewer')).rejects.toThrow(/is required/);
    await expect(requireRole(db, randomUUID(), 'viewer')).rejects.toThrow(/is required/);
  });

  it('lists the credential ids of a maintainer', async () => {
    const id = await add('viewer');
    expect(await listPasskeyIds(db, id)).toEqual([]);
    const credentialId = Buffer.from(randomUUID());
    await addPasskey(db, { maintainerId: id, credentialId, publicKey: Buffer.from('k'), signCount: 0n });
    expect(await listPasskeyIds(db, id)).toEqual([credentialId]);
  });
});
