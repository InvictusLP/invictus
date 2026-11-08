import { randomBytes } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { recordAudit } from '../../src/audit.ts';
import { openSession as admitSession } from '../../src/auth/open-session.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const cookie = (session: Opened) => `__Host-invictus_session=${session.cookie}`;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 8, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

/** Recomputes the chain the way `audit.append` states it, from the stored rows alone. */
const BROKEN_LINKS = `
WITH rows AS (
  SELECT id, prev_hash, hash, lag(hash) OVER (ORDER BY id) AS before,
    sha256(prev_hash || convert_to(concat_ws('|', (occurred_at AT TIME ZONE 'UTC')::text, actor_kind, actor_id::text,
      action, coalesce(subject, ''), details::text), 'UTF8')) AS expected
  FROM audit.log)
SELECT count(*)::int AS broken FROM rows
WHERE hash <> expected OR prev_hash <> coalesce(before, decode(repeat('00', 32), 'hex'))`;

describe('the audit log', () => {
  it('chains concurrent records, each hash covering its row and the one before', async () => {
    const mine = await openSession(reader, redis, 'did:privy:audit-chain');
    await Promise.all(
      Array.from({ length: 12 }, (_, n) =>
        recordAudit(reader, {
          action: 'session_revoke',
          principal: mine.principal,
          details: { count: n },
          ip: '10.0.0.1',
        }),
      ),
    );
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM audit.log');
    expect(rows[0].n).toBeGreaterThanOrEqual(12);
    expect((await owner.query(BROKEN_LINKS)).rows[0].broken).toBe(0);
  });

  it('is written only through the function: no app role may insert, update or delete', async () => {
    for (const statement of [
      "INSERT INTO audit.log (actor_kind, action, prev_hash, hash) VALUES ('system', 'x', decode(repeat('00', 32), 'hex'), decode(repeat('01', 32), 'hex'))",
      'UPDATE audit.log SET action = $$x$$',
      'DELETE FROM audit.log',
    ])
      await expect(reader.query(statement)).rejects.toMatchObject({ code: '42501' });
  });

  it('takes only codes and integers, so no free text or secret can be recorded', async () => {
    const entry = { action: 'wallet_remove', principal: undefined, ip: '10.0.0.1' } as const;
    await expect(recordAudit(reader, { ...entry, details: { note: 'did:privy:abc secret token' } })).rejects.toThrow(
      TypeError,
    );
    await expect(recordAudit(reader, { ...entry, details: { count: 1.5 } })).rejects.toThrow(TypeError);
    await expect(recordAudit(reader, { ...entry, subject: '0xdeadbeef with spaces' })).rejects.toThrow(TypeError);
  });

  it('records a session revocation and a wallet removal with who and what, and the address', async () => {
    const mine = await openSession(reader, redis, 'did:privy:audit-actions');
    await openSession(reader, redis, 'did:privy:audit-actions', 'Safari');
    const ended = await app.inject({
      method: 'DELETE',
      url: '/v1/me/sessions',
      headers: { cookie: cookie(mine), origin: webOrigin },
    });
    expect(ended.statusCode).toBe(204);
    const wallet = (
      await owner.query(
        `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', decode(repeat('7a', 20), 'hex'), 'embedded', 'created')
         RETURNING id`,
        [mine.principal],
      )
    ).rows[0].id;
    const removed = await app.inject({
      method: 'DELETE',
      url: `/v1/me/wallets/evm:0x${'7a'.repeat(20)}`,
      headers: { cookie: cookie(mine), origin: webOrigin },
    });
    expect(removed.statusCode).toBe(204);
    const { rows } = await owner.query(
      `SELECT l.action, l.subject, l.details, i.audit_id IS NOT NULL AS has_ip
       FROM audit.log l LEFT JOIN audit.ips i ON i.audit_id = l.id WHERE l.actor_id = $1 ORDER BY l.id`,
      [mine.principal],
    );
    expect(rows).toEqual([
      { action: 'session_revoke', subject: null, details: { count: 1 }, has_ip: true },
      { action: 'wallet_remove', subject: wallet, details: {}, has_ip: true },
    ]);
  });

  it('rolls the record back with the action, so a failed removal leaves none', async () => {
    const mine = await openSession(reader, redis, 'did:privy:audit-rollback');
    const before = (await owner.query('SELECT count(*)::int AS n FROM audit.log')).rows[0].n;
    const missing = await app.inject({
      method: 'DELETE',
      url: `/v1/me/wallets/evm:0x${'7b'.repeat(20)}`,
      headers: { cookie: cookie(mine), origin: webOrigin },
    });
    expect(missing.statusCode).toBe(404);
    expect((await owner.query('SELECT count(*)::int AS n FROM audit.log')).rows[0].n).toBe(before);
  });
});

describe('sign-in audit identity', () => {
  it.each([false, true])('retains only a principal that survives rollback (existing: %s)', async (existing) => {
    const user = `did:privy:refusal-${existing}`;
    const principal = existing ? (await openSession(reader, redis, user)).principal : null;
    const before = (await owner.query('SELECT coalesce(max(id), 0) AS id FROM audit.log')).rows[0].id;
    await expect(
      admitSession(reader, {
        privyUserId: user,
        tokenHash: randomBytes(32),
        device: 'test',
        previousHash: undefined,
        inviteCode: undefined,
        open: false,
        ip: '192.0.2.1',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'invite_required' });
    expect((await owner.query('SELECT actor_id, action FROM audit.log WHERE id > $1', [before])).rows).toEqual([
      { actor_id: principal, action: 'sign_in_refused' },
    ]);
    expect((await owner.query('SELECT id FROM users.principals WHERE privy_user_id = $1', [user])).rowCount).toBe(
      existing ? 1 : 0,
    );
  });

  it('records the carried owner as subject and the signing-in principal as actor', async () => {
    const carried = await openSession(reader, redis, 'did:privy:carried-audit');
    const tokenHash = randomBytes(32);
    const before = (await owner.query('SELECT coalesce(max(id), 0) AS id FROM audit.log')).rows[0].id;
    const opened = await admitSession(reader, {
      privyUserId: 'did:privy:new-audit',
      tokenHash,
      device: 'test',
      previousHash: Buffer.from(carried.hash, 'hex'),
      inviteCode: undefined,
      open: true,
      ip: '192.0.2.1',
    });
    expect(
      (await owner.query('SELECT actor_id, action, subject FROM audit.log WHERE id > $1 ORDER BY id', [before])).rows,
    ).toEqual([
      { actor_id: opened.principal, action: 'session_revoke', subject: carried.principal },
      { actor_id: opened.principal, action: 'sign_in', subject: null },
    ]);
  });
});
