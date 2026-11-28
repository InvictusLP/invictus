import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  acceptInvitations,
  addPasskey,
  changeRole,
  invitationHolds,
  inviteMaintainer,
  listMaintainers,
  MaintainerError,
  removeMaintainer,
} from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const sha = (text: string) => createHash('sha256').update(text).digest();
const NOW = new Date('2026-11-09T12:00:00Z');
const IP = '203.0.113.9';

let database: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  db = database.owner;
});
afterAll(() => database.drop());

const add = async (role: string) =>
  (
    await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('M', ${`${randomUUID()}@example.org`}, ${role})
      RETURNING id`.execute(db)
  ).rows[0]?.id ?? '';
const actor = (actorId: string) => ({ actorId, ip: IP });
const audits = async (action: string) =>
  (
    await sql<{ subject: string; details: Record<string, unknown> }>`
    SELECT subject, details FROM audit.log WHERE action = ${action} ORDER BY id`.execute(db)
  ).rows;

describe('inviting a maintainer', () => {
  it('lists them with no passkey, an invitation and an audit record; only an admin may', async () => {
    const admin = await add('admin');
    const id = await inviteMaintainer(db, actor(admin), {
      login: 'new@example.org',
      name: 'New',
      role: 'operator',
      tokenHash: sha('code'),
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    });
    const listed = (await listMaintainers(db)).find((row) => row.id === id);
    expect(listed).toMatchObject({ login: 'new@example.org', role: 'operator', passkeys: 0, removedAt: null });
    expect((await audits('maintainer_invite')).at(-1)).toEqual({ subject: id, details: { role: 'operator' } });
    await expect(
      inviteMaintainer(db, actor(await add('operator')), {
        login: 'x@example.org',
        name: 'X',
        role: 'viewer',
        tokenHash: sha('x'),
        expiresAt: NOW,
      }),
    ).rejects.toThrow(/role admin is required/);
    await expect(
      inviteMaintainer(db, actor(admin), {
        login: 'new@example.org',
        name: 'Again',
        role: 'viewer',
        tokenHash: sha('again'),
        expiresAt: NOW,
      }),
    ).rejects.toMatchObject({ code: 'exists' });
  });

  it('holds only for the invited maintainer, unused and unexpired', async () => {
    const admin = await add('admin');
    const id = await inviteMaintainer(db, actor(admin), {
      login: `${randomUUID()}@example.org`,
      name: 'I',
      role: 'viewer',
      tokenHash: sha('inv'),
      expiresAt: new Date(NOW.getTime() + 1000),
    });
    expect(await invitationHolds(db, sha('inv'), id, NOW)).toBe(true);
    expect(await invitationHolds(db, sha('other'), id, NOW)).toBe(false);
    expect(await invitationHolds(db, sha('inv'), await add('viewer'), NOW)).toBe(false);
    expect(await invitationHolds(db, sha('inv'), id, new Date(NOW.getTime() + 2000))).toBe(false);
    await acceptInvitations(db, id, NOW);
    expect(await invitationHolds(db, sha('inv'), id, NOW)).toBe(false);
  });
});

describe('roles and offboarding', () => {
  it('changes a role with before and after in the record, for an admin only', async () => {
    const admin = await add('admin');
    const target = await add('viewer');
    await changeRole(db, actor(admin), target, 'operator');
    expect((await audits('maintainer_role')).at(-1)).toEqual({
      subject: target,
      details: { before: 'viewer', after: 'operator' },
    });
    await expect(changeRole(db, actor(await add('operator')), target, 'admin')).rejects.toThrow(
      /role admin is required/,
    );
    await expect(changeRole(db, actor(admin), randomUUID(), 'viewer')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps the last admin: it can be neither demoted nor removed, and a second admin frees it', async () => {
    const own = await createTestDatabase(inject('databaseUrl'));
    try {
      const one = (
        await sql<{
          id: string;
        }>`INSERT INTO console.maintainers (name, login, role) VALUES ('A', 'a@example.org', 'admin') RETURNING id`.execute(
          own.owner,
        )
      ).rows[0]?.id as string;
      await expect(changeRole(own.owner, actor(one), one, 'viewer')).rejects.toBeInstanceOf(MaintainerError);
      await expect(removeMaintainer(own.owner, actor(one), one, NOW)).rejects.toMatchObject({ code: 'last_admin' });
      const two = (
        await sql<{
          id: string;
        }>`INSERT INTO console.maintainers (name, login, role) VALUES ('B', 'b@example.org', 'admin') RETURNING id`.execute(
          own.owner,
        )
      ).rows[0]?.id as string;
      await expect(changeRole(own.owner, actor(one), two, 'viewer')).resolves.toBeUndefined();
      await expect(removeMaintainer(own.owner, actor(two), one, NOW)).rejects.toThrow(/role admin is required/);
    } finally {
      await own.drop();
    }
  });

  it('removes a maintainer with their passkeys and sessions, and keeps them listed as removed', async () => {
    const admin = await add('admin');
    const target = await add('operator');
    await addPasskey(db, {
      maintainerId: target,
      credentialId: Buffer.from(randomUUID()),
      publicKey: Buffer.from('k'),
      signCount: 0n,
    });
    await sql`INSERT INTO console.sessions (maintainer_id, token_hash, device_hash) VALUES (${target}, ${sha('t')}, ${sha('d')})`.execute(
      db,
    );
    await removeMaintainer(db, actor(admin), target, NOW);
    const row = (await listMaintainers(db)).find((entry) => entry.id === target);
    expect(row).toMatchObject({ passkeys: 0, sessions: 0, removedAt: NOW });
    expect((await audits('maintainer_remove')).at(-1)).toEqual({ subject: target, details: { role: 'operator' } });
    await expect(removeMaintainer(db, actor(admin), target, NOW)).rejects.toMatchObject({ code: 'not_found' });
  });
});
