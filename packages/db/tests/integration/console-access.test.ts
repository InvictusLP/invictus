import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  AccessError,
  addAccessRule,
  createInvitation,
  listAccessRules,
  listInvitations,
  revokeAccessRule,
  revokeInvitation,
} from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const sha = (text: string) => createHash('sha256').update(text).digest();
const IP = '203.0.113.9';
const LATER = new Date('2030-01-01T00:00:00Z');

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

describe('invitations', () => {
  it('stores only the hash, lists it, audits it, and an operator may; a viewer may not', async () => {
    const operator = await add('operator');
    const viewer = await add('viewer');
    const id = await createInvitation(db, actor(operator), { codeHash: sha('c1'), expiresAt: LATER, reason: 'launch' });
    expect(id).toBe(sha('c1').toString('hex'));
    expect((await listInvitations(db, 100)).find((row) => row.id === id)).toMatchObject({
      createdBy: operator,
      usedAt: null,
      revokedAt: null,
    });
    expect((await audits('invitation_create')).at(-1)).toMatchObject({ subject: id, details: { reason: 'launch' } });
    await expect(
      createInvitation(db, actor(viewer), { codeHash: sha('c2'), expiresAt: LATER, reason: 'x' }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('revokes an unused one once; a second revoke or an unknown id is not_found', async () => {
    const operator = await add('operator');
    const id = await createInvitation(db, actor(operator), { codeHash: sha('c3'), expiresAt: LATER, reason: 'r' });
    await revokeInvitation(db, actor(operator), id, 'sent to the wrong person');
    const row = (await listInvitations(db, 100)).find((entry) => entry.id === id);
    expect(row?.revokedAt).toBeInstanceOf(Date);
    await expect(revokeInvitation(db, actor(operator), id, 'again')).rejects.toBeInstanceOf(AccessError);
    await expect(revokeInvitation(db, actor(operator), '00'.repeat(32), 'none')).rejects.toBeInstanceOf(AccessError);
  });
});

describe('access rules', () => {
  it('adds and revokes with a reason and an audit record; only an admin may', async () => {
    const admin = await add('admin');
    const operator = await add('operator');
    const id = await addAccessRule(db, actor(admin), {
      effect: 'ban',
      subjectKind: 'identity',
      subject: 'did:privy:abc',
      reason: 'abuse',
    });
    expect((await listAccessRules(db, 100)).find((rule) => rule.id === id)).toMatchObject({
      effect: 'ban',
      subject: 'did:privy:abc',
      reason: 'abuse',
      revokedAt: null,
    });
    await expect(
      addAccessRule(db, actor(operator), { effect: 'allow', subjectKind: 'identity', subject: 'x', reason: 'r' }),
    ).rejects.toMatchObject({ code: '42501' });
    await revokeAccessRule(db, actor(admin), id, 'appeal upheld');
    expect((await listAccessRules(db, 100)).find((rule) => rule.id === id)?.revokedAt).toBeInstanceOf(Date);
    await expect(revokeAccessRule(db, actor(admin), id, 'again')).rejects.toBeInstanceOf(AccessError);
    expect((await audits('access_rule_revoke')).at(-1)?.details).toMatchObject({ reason: 'appeal upheld' });
  });
});
