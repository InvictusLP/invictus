import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { decideSuspension, listSuspensions, SuspensionError } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
const ids: string[] = [];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  for (const day of [1, 2, 3]) {
    const principal = (await sql<{ id: string }>`INSERT INTO users.principals DEFAULT VALUES RETURNING id`.execute(db))
      .rows[0]?.id;
    const row = await sql<{ id: string }>`
      INSERT INTO compliance.suspensions (principal_id, reason, opened_at)
      VALUES (${principal}, 'screening hit', ${`2026-11-0${day}T00:00:00Z`}) RETURNING id`.execute(db);
    ids.push(row.rows[0]?.id ?? '');
  }
});
afterAll(() => own.drop());

const actorOf = async (role: string) => ({
  actorId:
    (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('S', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});

describe('suspensions', () => {
  it('pages newest first by keyset, with no row twice', async () => {
    const first = await listSuspensions(db, { open: true, limit: 2, after: null });
    expect(first.map((row) => row.id)).toEqual([ids[2], ids[1]]);
    const last = first.at(-1);
    const second = await listSuspensions(db, {
      open: true,
      limit: 2,
      after: last ? { openedAt: last.openedAt, id: last.id } : null,
    });
    expect(second.map((row) => row.id)).toEqual([ids[0]]);
  });

  it('lets an operator uphold but not lift; an admin lifts; each once, with the reason audited', async () => {
    const operator = await actorOf('operator');
    const admin = await actorOf('admin');
    await expect(
      decideSuspension(db, operator, { id: ids[0] ?? '', decision: 'lifted', reason: 'cleared' }),
    ).rejects.toThrow(/role admin is required/);
    await decideSuspension(db, operator, { id: ids[0] ?? '', decision: 'upheld', reason: 'true match' });
    await expect(
      decideSuspension(db, admin, { id: ids[0] ?? '', decision: 'lifted', reason: 'again' }),
    ).rejects.toMatchObject({ code: 'decided' });
    await decideSuspension(db, admin, { id: ids[1] ?? '', decision: 'lifted', reason: 'false positive' });
    const open = await listSuspensions(db, { open: true, limit: 10, after: null });
    expect(open.map((row) => row.id)).toEqual([ids[2]]);
    const { rows } = await sql<{ details: Record<string, string> }>`
      SELECT details FROM audit.log WHERE action = 'suspension_decide' AND subject = ${ids[1] ?? ''}`.execute(db);
    expect(rows[0]?.details).toMatchObject({ before: 'open', after: 'lifted', reason: 'false positive' });
  });

  it('answers not_found for an unknown id', async () => {
    await expect(
      decideSuspension(db, await actorOf('admin'), { id: randomUUID(), decision: 'upheld', reason: 'none' }),
    ).rejects.toBeInstanceOf(SuspensionError);
  });
});
