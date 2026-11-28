import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { listTraders, setTraderStatus, TraderError } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
const ids: string[] = [];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  for (const day of [1, 2, 3]) {
    const id = randomUUID();
    ids.push(id);
    await sql`INSERT INTO users.principals (id) VALUES (${id})`.execute(db);
    await sql`INSERT INTO users.consents (id, principal_id, kind, text_version) VALUES (${id}, ${id}, 'public_profile', 'v1')`.execute(
      db,
    );
    await sql`
      INSERT INTO social.traders (principal_id, alias, consent_id, listed_at)
      VALUES (${id}, ${`trader_${day}`}, ${id}, ${`2026-11-0${day}T00:00:00Z`})`.execute(db);
  }
});
afterAll(() => own.drop());

const actorOf = async (role: string) => ({
  actorId:
    (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('T', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});

describe('traders', () => {
  it('pages newest first by keyset and filters by status', async () => {
    const first = await listTraders(db, { status: null, limit: 2, after: null });
    expect(first.map((row) => row.alias)).toEqual(['trader_3', 'trader_2']);
    const last = first.at(-1);
    const second = await listTraders(db, {
      status: null,
      limit: 2,
      after: last ? { listedAt: last.listedAt, principalId: last.principalId } : null,
    });
    expect(second.map((row) => row.alias)).toEqual(['trader_1']);
    expect(await listTraders(db, { status: 'paused', limit: 5, after: null })).toEqual([]);
  });

  it('lets an operator pause and delist, only an admin list again; the reason is audited, and kept for a delisting', async () => {
    const operator = await actorOf('operator');
    const admin = await actorOf('admin');
    const id = ids[0] ?? '';
    await setTraderStatus(db, operator, { principalId: id, status: 'paused', reason: 'under review' });
    expect((await listTraders(db, { status: 'paused', limit: 5, after: null }))[0]).toMatchObject({
      statusReason: null,
    });
    await setTraderStatus(db, operator, { principalId: id, status: 'delisted', reason: 'misleading bio' });
    expect((await listTraders(db, { status: 'delisted', limit: 5, after: null }))[0]).toMatchObject({
      statusReason: 'misleading bio',
    });
    await expect(
      setTraderStatus(db, operator, { principalId: id, status: 'listed', reason: 'appeal' }),
    ).rejects.toThrow(/role admin is required/);
    await setTraderStatus(db, admin, { principalId: id, status: 'listed', reason: 'appeal upheld' });
    expect(
      (await listTraders(db, { status: 'listed', limit: 5, after: null })).map((row) => row.principalId),
    ).toContain(id);
    const { rows } = await sql<{ details: Record<string, string> }>`
      SELECT details FROM audit.log WHERE action = 'trader_status' AND subject = ${id} ORDER BY id`.execute(db);
    expect(rows.at(-1)?.details).toMatchObject({ before: 'delisted', after: 'listed', reason: 'appeal upheld' });
  });

  it('answers not_found for an unknown trader and unchanged for no change', async () => {
    const admin = await actorOf('admin');
    await expect(
      setTraderStatus(db, admin, { principalId: randomUUID(), status: 'paused', reason: 'none' }),
    ).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(
      setTraderStatus(db, admin, { principalId: ids[1] ?? '', status: 'listed', reason: 'same' }),
    ).rejects.toBeInstanceOf(TraderError);
  });
});
