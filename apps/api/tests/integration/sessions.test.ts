import { sessionPageSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const open = (user: string, device?: string) => openSession(reader, redis, user, device);

const call = (method: 'GET' | 'DELETE', url: string, session: Opened) =>
  app.inject({
    method,
    url,
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      ...(method === 'GET' ? {} : { origin: webOrigin }),
    },
  });

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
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

describe('sessions', () => {
  it('lists the account’s sessions with the current one marked, and no other account’s', async () => {
    const a = await open('did:privy:list-a', 'Firefox');
    const second = await open('did:privy:list-a', 'Safari');
    await open('did:privy:list-b', 'Chrome');
    const res = await call('GET', '/v1/me/sessions', a);
    expect(res.statusCode).toBe(200);
    const page = sessionPageSchema.parse(res.json());
    expect(page.sessions.map((s) => [s.device, s.current]).sort()).toEqual([
      ['Firefox', true],
      ['Safari', false],
    ]);
    expect(page.nextCursor).toBeNull();
    expect(second.principal).toBe(a.principal);
  });

  it('pages by cursor and refuses one that is not ours', async () => {
    const first = await open('did:privy:page');
    await open('did:privy:page');
    await open('did:privy:page');
    const one = await call('GET', '/v1/me/sessions?limit=2', first);
    const { nextCursor, sessions } = one.json();
    expect(sessions).toHaveLength(2);
    expect(nextCursor).toBe('2');
    expect((await call('GET', `/v1/me/sessions?limit=2&cursor=${nextCursor}`, first)).json().sessions).toHaveLength(1);
    expect((await call('GET', '/v1/me/sessions?cursor=abc', first)).statusCode).toBe(400);
  });

  it('ends one session: the next request with its cookie is 401, and every process is told', async () => {
    const mine = await open('did:privy:revoke');
    const other = await open('did:privy:revoke', 'Safari');
    const id = (await call('GET', '/v1/me/sessions', mine))
      .json()
      .sessions.find((s: { current: boolean }) => !s.current).id;
    const subscriber = redis.duplicate();
    // The channel is the environment's, shared by every file of the run: wait for this session's hash, not the first.
    const heard = new Promise<string>((resolve) =>
      subscriber.on('message', (_c, text) => {
        if (text === other.hash) resolve(text);
      }),
    );
    await subscriber.subscribe('local:session:revoked');
    expect((await call('DELETE', `/v1/me/sessions/${id}`, mine)).statusCode).toBe(204);
    expect(await heard).toBe(other.hash);
    subscriber.disconnect();
    const after = await call('GET', '/v1/me', other);
    expect(after.statusCode).toBe(401);
    expect(after.json().code).toBe('session_ended');
    const { rows } = await owner.query('SELECT revoked_at FROM users.sessions WHERE token_hash = decode($1, $2)', [
      other.hash,
      'hex',
    ]);
    expect(rows[0].revoked_at).not.toBeNull();
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(200);
  });

  it('revokes the caller’s own session by id and clears the cookie', async () => {
    const mine = await open('did:privy:revoke-own');
    const id = (await call('GET', '/v1/me/sessions', mine)).json().sessions[0].id;
    const res = await call('DELETE', `/v1/me/sessions/${id}`, mine);
    expect(res.statusCode).toBe(204);
    expect(res.headers['set-cookie']).toMatch(
      /^__Host-invictus_session=; Max-Age=0; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(401);
  });

  it('answers 404 for another account’s session id, and leaves that session alive', async () => {
    const a = await open('did:privy:owner-a');
    const b = await open('did:privy:owner-b');
    const bId = (await call('GET', '/v1/me/sessions', b)).json().sessions[0].id;
    expect((await call('DELETE', `/v1/me/sessions/${bId}`, a)).statusCode).toBe(404);
    expect((await call('DELETE', '/v1/me/sessions/does-not-exist', a)).statusCode).toBe(404);
    expect((await call('GET', '/v1/me/sessions', b)).statusCode).toBe(200);
  });

  it('ends every other session and keeps this one', async () => {
    const keep = await open('did:privy:others');
    const gone = await open('did:privy:others');
    expect((await call('DELETE', '/v1/me/sessions', keep)).statusCode).toBe(204);
    expect((await call('GET', '/v1/me/sessions', gone)).statusCode).toBe(401);
    expect((await call('GET', '/v1/me/sessions', keep)).statusCode).toBe(200);
  });

  it('ends this session on delete and clears the cookie', async () => {
    const mine = await open('did:privy:delete');
    const res = await call('DELETE', '/v1/session', mine);
    expect(res.statusCode).toBe(204);
    expect(res.headers['set-cookie']).toMatch(
      /^__Host-invictus_session=; Max-Age=0; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(401);
  });

  it('writes the touch to the cache and the row, once a minute', async () => {
    const mine = await open('did:privy:touch');
    await owner.query(
      "UPDATE users.sessions SET last_active_at = now() - interval '1 hour' WHERE token_hash = decode($1, 'hex')",
      [mine.hash],
    );
    const old = Date.now() - 120_000;
    await redis.hset(`local:session:${mine.hash}`, 'seen_ms', String(old));
    await call('GET', '/v1/me/sessions', mine);
    // The touch runs after the answer is sent; the default wait of one second is short when the whole suite runs.
    const wait = { timeout: 10_000 };
    await expect
      .poll(async () => Number(await redis.hget(`local:session:${mine.hash}`, 'seen_ms')), wait)
      .toBeGreaterThan(old);
    await expect
      .poll(async () => {
        const { rows } = await owner.query(
          "SELECT last_active_at > now() - interval '1 minute' AS fresh FROM users.sessions WHERE token_hash = decode($1, 'hex')",
          [mine.hash],
        );
        return rows[0].fresh;
      }, wait)
      .toBe(true);
  });
});

describe('a refused account', () => {
  const address = Buffer.alloc(20, 0x5a);
  const stale = (session: Opened) =>
    redis.hset(`local:session:${session.hash}`, 'seen_ms', String(Date.now() - 120_000));
  const ended = async (session: Opened) =>
    (
      await owner.query(
        "SELECT revoked_at IS NOT NULL AS ended FROM users.sessions WHERE token_hash = decode($1, 'hex')",
        [session.hash],
      )
    ).rows[0].ended;
  const wait = { timeout: 10_000 };

  const cases: [string, (principal: string) => Promise<unknown>][] = [
    ['is suspended', (p) => owner.query("UPDATE users.principals SET status = 'suspended' WHERE id = $1", [p])],
    ['is closed', (p) => owner.query("UPDATE users.principals SET status = 'closed' WHERE id = $1", [p])],
    [
      'has an open suspension',
      (p) => owner.query("INSERT INTO compliance.suspensions (principal_id, reason) VALUES ($1, 'review')", [p]),
    ],
    [
      'holds a newly sanctioned wallet',
      async (p) => {
        await owner.query(
          "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', $2, 'embedded', 'created')",
          [p, address],
        );
        await owner.query(
          "INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at) VALUES ('evm', $1, 'test', now()) ON CONFLICT DO NOTHING",
          [address],
        );
      },
    ],
  ];

  it.each(cases)('loses every session at its next touch when it %s', async (label, refuse) => {
    const user = `did:privy:refused-${label.replaceAll(' ', '-')}`;
    const mine = await open(user);
    const other = await open(user, 'Safari');
    await refuse(mine.principal);
    await stale(mine);
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(200);
    await expect.poll(() => ended(other), wait).toBe(true);
    expect(await ended(mine)).toBe(true);
    for (const session of [mine, other]) expect((await call('GET', '/v1/me/sessions', session)).statusCode).toBe(401);
  });

  it.each([false, true])('retries committed revocations after cache failure (old session: %s)', async (old) => {
    const user = `did:privy:touch-cache-retry-${old}`;
    const mine = await open(user);
    const other = await open(user, 'Safari');
    if (old) {
      await owner.query(
        "UPDATE users.sessions SET created_at = now() - interval '100 years' WHERE token_hash = decode($1, 'hex')",
        [other.hash],
      );
    }
    await owner.query("UPDATE users.principals SET status = 'suspended' WHERE id = $1", [mine.principal]);
    const multi = redis.multi.bind(redis);
    redis.multi = (() => {
      throw new Error('cache unavailable');
    }) as never;
    try {
      expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(200);
      await expect.poll(() => ended(mine), wait).toBe(true);
      await expect.poll(() => redis.exists(`local:touch:${mine.hash}`), wait).toBe(0);
      expect(await ended(other)).toBe(true);
      expect(await redis.hexists(`local:session:${mine.hash}`, 'revoked')).toBe(0);
    } finally {
      redis.multi = multi;
    }
    // Restoring the account must not revive sessions already revoked in the committed transaction.
    await owner.query("UPDATE users.principals SET status = 'active' WHERE id = $1", [mine.principal]);
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(200);
    await expect.poll(() => redis.hexists(`local:session:${other.hash}`, 'revoked'), wait).toBe(1);
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(401);
    expect((await call('GET', '/v1/me/sessions', other)).statusCode).toBe(401);
  });

  it('keeps the sessions of an account that is allowed one, and of a lifted suspension', async () => {
    const mine = await open('did:privy:refused-lifted');
    await owner.query(
      `INSERT INTO compliance.suspensions (principal_id, reason, decision, decided_by, decided_at)
       SELECT $1, 'review', 'lifted', m.id, now() FROM console.maintainers m LIMIT 1`,
      [mine.principal],
    );
    await stale(mine);
    expect((await call('GET', '/v1/me/sessions', mine)).statusCode).toBe(200);
    await expect
      .poll(async () => Number(await redis.hget(`local:session:${mine.hash}`, 'seen_ms')), wait)
      .toBeGreaterThan(Date.now() - 60_000);
    expect(await ended(mine)).toBe(false);
  });
});

describe('a Redis failure while ending a session', () => {
  it('rolls the revocation back, so a retry ends it for real', async () => {
    const mine = await open('did:privy:redis-down');
    const other = await open('did:privy:redis-down', 'Safari');
    const id = (await call('GET', '/v1/me/sessions', mine))
      .json()
      .sessions.find((s: { current: boolean }) => !s.current).id;
    const multi = redis.multi.bind(redis);
    redis.multi = (() => {
      throw new Error('redis down');
    }) as never;
    try {
      expect((await call('DELETE', `/v1/me/sessions/${id}`, mine)).statusCode).toBe(500);
    } finally {
      redis.multi = multi;
    }
    const { rows } = await owner.query("SELECT revoked_at FROM users.sessions WHERE token_hash = decode($1, 'hex')", [
      other.hash,
    ]);
    expect(rows[0].revoked_at).toBeNull();
    expect((await call('DELETE', `/v1/me/sessions/${id}`, mine)).statusCode).toBe(204);
    expect((await call('GET', '/v1/me/sessions', other)).statusCode).toBe(401);
  });
});

describe('row-level security', () => {
  it('shows one principal none of another’s sessions, even with no check of the API’s own', async () => {
    const a = await open('did:privy:rls-a');
    const b = await open('did:privy:rls-b');
    const { privateDb } = await import('../../src/auth/db.ts');
    const db = privateDb(reader);
    const seen = await db(
      a.principal,
      async (client) => (await client.query('SELECT principal_id FROM users.sessions')).rows,
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((row: { principal_id: string }) => row.principal_id === a.principal)).toBe(true);
    const own = await db(
      a.principal,
      async (client) =>
        (await client.query('SELECT 1 FROM users.sessions WHERE principal_id = $1', [b.principal])).rows,
    );
    expect(own).toHaveLength(0);
    await expect(db('not-a-uuid', async () => 1)).rejects.toThrow('not a principal id');
  });
});
