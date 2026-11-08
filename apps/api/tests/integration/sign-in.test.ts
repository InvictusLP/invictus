import { createHash, randomUUID } from 'node:crypto';
import { accountSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { createLogger } from '@invictus/observability';
import { createAccessTokenVerifier } from '@invictus/wallets';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { TurnstileUnavailable } from '../../src/auth/turnstile.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { type ApiSettings, defaultSettings } from '../../src/settings.ts';
import { serverBase, webOrigin } from '../fakes/services.ts';

const AUDIENCE = 'app-test';
const COOKIE = '__Host-invictus_session';
let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;
let open: boolean;
let sign: (claims?: { sub?: string; aud?: string; exp?: number }) => Promise<string>;
let turnstile: (token: string) => Promise<boolean>;
const logged: string[] = [];

// Every sign-in costs 10 of a burst of 30 per address; the tests sign in far more often than one address may.
const settings = () =>
  ({
    ...defaultSettings,
    'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 60_000, burst: 6000 } },
    'api.account': { open, consents: [] },
  }) satisfies ApiSettings;

const signIn = async (body: Record<string, unknown>, headers: Record<string, string> = {}, token?: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/session',
    headers: { origin: webOrigin, 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...headers },
    payload: { privyToken: token ?? (await sign()), turnstileToken: 'good', ...body },
  });
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  /^__Host-invictus_session=([^;]+);/.exec(String(res.headers['set-cookie']))?.[1] ?? '';
const rows = async (sql: string, ...values: unknown[]) => (await owner.query(sql, values)).rows;
const count = async (sql: string, ...values: unknown[]) => Number((await rows(sql, ...values))[0]?.n);

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  sign = ({ sub = 'did:privy:alice', aud = AUDIENCE, exp = Math.floor(Date.now() / 1000) + 600 } = {}) =>
    new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setSubject(sub)
      .setIssuer('privy.io')
      .setAudience(aud)
      .setExpirationTime(exp)
      .sign(privateKey);
  const log = createLogger({
    service: 'api',
    role: 'api',
    version: '0',
    env: 'local',
    destination: { write: (line: string) => void logged.push(line) },
  });
  app = await buildServer({
    ...serverBase,
    settings,
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log,
    lifecycle: { draining: false },
    signIn: {
      verifyAccessToken: createAccessTokenVerifier({
        issuer: 'privy.io',
        audience: AUDIENCE,
        fetchKeys: async () => ({ keys: [jwk] }),
      }),
      verifyTurnstile: (token) => turnstile(token),
    },
  });
});

beforeEach(() => {
  open = true;
  turnstile = async (token) => token === 'good';
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('createSession', () => {
  it('signs in end to end: cookie set, account answered, the cookie works, deleting it ends it', async () => {
    const res = await signIn(
      {},
      { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0' },
    );
    expect(res.json()).toMatchObject({});
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const cookie = cookieOf(res);
    expect(res.headers['set-cookie']).toBe(
      `${COOKIE}=${cookie}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax`,
    );
    expect(cookie).toHaveLength(43);
    const account = accountSchema.parse(res.json());
    const me = await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${cookie}` } });
    expect(accountSchema.parse(me.json()).id).toBe(account.id);
    const hash = createHash('sha256').update(cookie).digest();
    const stored = await rows('SELECT device, revoked_at FROM users.sessions WHERE token_hash = $1', hash);
    expect(stored).toEqual([{ device: 'Firefox on Linux', revoked_at: null }]);
    expect(await count('SELECT count(*) AS n FROM users.sessions s WHERE s::text LIKE $1', `%${cookie}%`)).toBe(0);
    const out = await app.inject({
      method: 'DELETE',
      url: '/v1/session',
      headers: { origin: webOrigin, cookie: `${COOKIE}=${cookie}` },
    });
    expect(out.statusCode).toBe(204);
    expect((await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${cookie}` } })).statusCode).toBe(401);
  });

  it('records the sign-in and its address in the audit log, in the same transaction as the session', async () => {
    expect((await signIn({}, {}, await sign({ sub: 'did:privy:audited' }))).statusCode).toBe(201);
    const principal = (await rows('SELECT id FROM users.principals WHERE privy_user_id = $1', 'did:privy:audited'))[0]
      ?.id as string;
    const log = await rows(
      `SELECT l.action, l.details, host(i.ip) AS ip FROM audit.log l LEFT JOIN audit.ips i ON i.audit_id = l.id
       WHERE l.actor_id = $1`,
      principal,
    );
    expect(log).toEqual([{ action: 'sign_in', details: { method: 'privy' }, ip: expect.any(String) }]);
  });

  it('opens a new session id each time and ends the one the request carried', async () => {
    const first = cookieOf(await signIn({}));
    const again = await signIn({}, { cookie: `${COOKIE}=${first}` });
    expect(cookieOf(again)).not.toBe(first);
    const old = await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${first}` } });
    expect(old.statusCode).toBe(401);
    expect(old.json().code).toBe('session_ended');
    expect(
      await count(
        'SELECT count(*) AS n FROM users.sessions WHERE token_hash = $1 AND revoked_at IS NOT NULL',
        createHash('sha256').update(first).digest(),
      ),
    ).toBe(1);
  });

  it.each(['multi', 'hset'])('a Redis %s failure revokes nothing and opens no session', async (failure) => {
    const first = cookieOf(await signIn({}));
    const sessions = () => count('SELECT count(*) AS n FROM users.sessions WHERE revoked_at IS NULL');
    const before = await sessions();
    const multi = redis.multi.bind(redis);
    redis.multi = (() => {
      if (failure === 'multi') throw new Error('redis down');
      const pipeline = multi();
      pipeline.exec = (async () => [
        [new Error('HSET failed'), null],
        [null, 1],
        [null, 0],
      ]) as never;
      return pipeline;
    }) as never;
    try {
      expect((await signIn({}, { cookie: `${COOKIE}=${first}` })).statusCode).toBe(500);
    } finally {
      redis.multi = multi;
    }
    expect(await sessions()).toBe(before);
    expect(await redis.hget(`local:session:${createHash('sha256').update(first).digest('hex')}`, 'revoked')).toBeNull();
    expect(
      await count(
        'SELECT count(*) AS n FROM users.sessions WHERE token_hash = $1 AND revoked_at IS NULL',
        createHash('sha256').update(first).digest(),
      ),
    ).toBe(1);
    expect((await signIn({}, { cookie: `${COOKIE}=${first}` })).statusCode).toBe(201);
  });

  it('ends in the database the session of another account that the request carried', async () => {
    const hashOf = (cookie: string) => createHash('sha256').update(cookie).digest();
    const bob = cookieOf(await signIn({}, {}, await sign({ sub: 'did:privy:carried-bob' })));
    const carol = await signIn({}, { cookie: `${COOKIE}=${bob}` }, await sign({ sub: 'did:privy:carried-carol' }));
    expect(carol.statusCode).toBe(201);
    const ended = 'SELECT count(*) AS n FROM users.sessions WHERE token_hash = $1 AND revoked_at IS NOT NULL';
    expect(await count(ended, hashOf(bob))).toBe(1);
    expect(await count(ended, hashOf(cookieOf(carol)))).toBe(0);
  });

  it('drops the cookie of an ended session, so the next sign-in is not blocked by it', async () => {
    const first = cookieOf(await signIn({}));
    await app.inject({
      method: 'DELETE',
      url: '/v1/session',
      headers: { origin: webOrigin, cookie: `${COOKIE}=${first}` },
    });
    const blocked = await signIn({}, { cookie: `${COOKIE}=${first}` });
    expect(blocked.statusCode).toBe(401);
    expect(blocked.json().code).toBe('session_ended');
    expect(blocked.headers['set-cookie']).toMatch(
      /^__Host-invictus_session=; Max-Age=0; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect((await signIn({})).statusCode).toBe(201);
  });

  it.each([
    ['an expired token', () => sign({ exp: Math.floor(Date.now() / 1000) - 600 })],
    ['another app’s token', () => sign({ aud: 'someone-else' })],
    ['a garbled token', async () => `${(await sign()).slice(0, -6)}AAAAAA`],
  ])('answers 401 and opens nothing for %s', async (_name, make) => {
    const before = await count('SELECT count(*) AS n FROM users.sessions');
    const res = await signIn({}, {}, await make());
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('invalid_token');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await count('SELECT count(*) AS n FROM users.sessions')).toBe(before);
  });

  it('refuses a failed challenge with 403, and a challenge it cannot check with 503, opening nothing', async () => {
    const before = await count('SELECT count(*) AS n FROM users.sessions');
    expect((await signIn({ turnstileToken: 'bad' })).json().code).toBe('challenge_failed');
    turnstile = async () => {
      throw new TurnstileUnavailable();
    };
    const down = await signIn({});
    expect(down.statusCode).toBe(503);
    expect(down.headers['set-cookie']).toBeUndefined();
    expect(await count('SELECT count(*) AS n FROM users.sessions')).toBe(before);
  });

  it('is 400 for a body with an unknown field', async () => {
    expect((await signIn({ extra: 1 })).statusCode).toBe(400);
  });
});

describe('who may sign in', () => {
  const principalOf = async (user: string) =>
    (await rows('SELECT id FROM users.principals WHERE privy_user_id = $1', user))[0]?.id as string;
  const sessionsOf = (id: string) => count('SELECT count(*) AS n FROM users.sessions WHERE principal_id = $1', id);
  // A watch list has no cap: n wallets whose address bytes are 1..n.
  const watch = (id: string, n: number) =>
    owner.query(
      `INSERT INTO wallet.wallets (principal_id, vm, address, kind)
       SELECT $1, 'evm', decode(lpad(to_hex(g), 40, '0'), 'hex'), 'watch' FROM generate_series(1, $2) g`,
      [id, n],
    );
  const addressOf = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

  it.each(['suspended', 'closed', 'erased'])(
    'refuses a %s account with 403, no cookie and no new session',
    async (status) => {
      const user = `did:privy:${status}`;
      await signIn({}, {}, await sign({ sub: user }));
      const id = await principalOf(user);
      await owner.query('UPDATE users.principals SET status = $2 WHERE id = $1', [id, status]);
      const before = await sessionsOf(id);
      const carried = cookieOf(await signIn({}, {}, await sign({ sub: `did:privy:carrier-${status}` })));
      const res = await signIn({}, { cookie: `${COOKIE}=${carried}` }, await sign({ sub: user }));
      expect(
        await redis.hget(`local:session:${createHash('sha256').update(carried).digest('hex')}`, 'revoked'),
      ).toBeNull();
      expect((await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${carried}` } })).statusCode).toBe(200);
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('account_unavailable');
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await sessionsOf(id)).toBe(before);
    },
  );

  it('refuses an open suspension and admits again once it is lifted', async () => {
    const user = 'did:privy:held';
    await signIn({}, {}, await sign({ sub: user }));
    const id = await principalOf(user);
    await owner.query("INSERT INTO compliance.suspensions (principal_id, reason) VALUES ($1, 'review')", [id]);
    expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(403);
    expect(await rows("SELECT details FROM audit.log WHERE actor_id = $1 AND action = 'sign_in_refused'", id)).toEqual([
      { details: { reason: 'account_unavailable' } },
    ]);
    const maintainer = (
      await rows("INSERT INTO console.maintainers (name, tailnet_login) VALUES ('m', 'm@x') RETURNING id")
    )[0]?.id;
    await owner.query(
      "UPDATE compliance.suspensions SET decision = 'lifted', decided_by = $2, decided_at = now() WHERE principal_id = $1",
      [id, maintainer],
    );
    expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(201);
  });

  it('refuses an account tied to a sanctioned address, leaving no session', async () => {
    const user = 'did:privy:sanctioned';
    await signIn({}, {}, await sign({ sub: user }));
    const id = await principalOf(user);
    const address = `\\x${'5a'.repeat(20)}`;
    await owner.query(
      "INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', $2, 'linked', 'linked')",
      [id, address],
    );
    await owner.query(
      "INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at) VALUES ('evm', $1, 'SDN', now())",
      [address],
    );
    const before = await sessionsOf(id);
    const res = await signIn({}, {}, await sign({ sub: user }));
    expect(res.statusCode).toBe(403);
    expect(await sessionsOf(id)).toBe(before);
  });

  it('screens every wallet of an account, past the first pages', async () => {
    const user = 'did:privy:watcher';
    await signIn({}, {}, await sign({ sub: user }));
    const id = await principalOf(user);
    await watch(id, 450);
    expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(201);
    await owner.query(
      "INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at) VALUES ('evm', $1, 'SDN', now())",
      [`\\x${(450).toString(16).padStart(40, '0')}`],
    );
    const before = await sessionsOf(id);
    expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(403);
    expect(await sessionsOf(id)).toBe(before);
    await owner.query('DELETE FROM compliance.sanctioned_addresses WHERE address = $1', [
      `\\x${(450).toString(16).padStart(40, '0')}`,
    ]);
  });

  describe('while access is closed', () => {
    beforeEach(() => {
      open = false;
    });

    it('keeps the carried session usable when the new account needs an invitation', async () => {
      open = true;
      const carried = cookieOf(await signIn({}, {}, await sign({ sub: 'did:privy:invite-carrier' })));
      open = false;
      const res = await signIn(
        {},
        { cookie: `${COOKIE}=${carried}` },
        await sign({ sub: 'did:privy:invite-rejected' }),
      );
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('invite_required');
      expect(
        await redis.hget(`local:session:${createHash('sha256').update(carried).digest('hex')}`, 'revoked'),
      ).toBeNull();
      expect((await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${carried}` } })).statusCode).toBe(200);
    });

    it('asks for an invitation and leaves no account behind', async () => {
      const res = await signIn({}, {}, await sign({ sub: 'did:privy:stranger' }));
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('invite_required');
      expect(await principalOf('did:privy:stranger')).toBeUndefined();
      // The account the attempt created is rolled back, so its refusal record names no one.
      expect(
        await rows(
          "SELECT actor_id FROM audit.log WHERE action = 'sign_in_refused' AND details->>'reason' = 'invite_required' ORDER BY id DESC LIMIT 1",
        ),
      ).toEqual([{ actor_id: null }]);
    });

    it('admits an allow rule, and a ban rule wins over it', async () => {
      const maintainer = (
        await rows("INSERT INTO console.maintainers (name, tailnet_login) VALUES ('r', 'r@x') RETURNING id")
      )[0]?.id;
      await owner.query(
        "INSERT INTO users.access_rules (effect, subject_kind, subject, created_by) VALUES ('allow', 'identity', 'did:privy:friend', $1)",
        [maintainer],
      );
      expect((await signIn({}, {}, await sign({ sub: 'did:privy:friend' }))).statusCode).toBe(201);
      await owner.query(
        "INSERT INTO users.access_rules (effect, subject_kind, subject, created_by) VALUES ('ban', 'identity', 'did:privy:friend', $1)",
        [maintainer],
      );
      expect((await signIn({}, {}, await sign({ sub: 'did:privy:friend' }))).statusCode).toBe(403);
    });

    it('lets a ban on an address past the first page win over an allow rule', async () => {
      const maintainer = (
        await rows("INSERT INTO console.maintainers (name, tailnet_login) VALUES ('b', 'b@x') RETURNING id")
      )[0]?.id;
      const user = 'did:privy:late-ban';
      await owner.query(
        "INSERT INTO users.access_rules (effect, subject_kind, subject, created_by) VALUES ('allow', 'identity', $1, $2)",
        [user, maintainer],
      );
      await signIn({}, {}, await sign({ sub: user }));
      await watch(await principalOf(user), 450);
      expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(201);
      await owner.query(
        "INSERT INTO users.access_rules (effect, subject_kind, subject, created_by) VALUES ('ban', 'address', $1, $2)",
        [addressOf(450), maintainer],
      );
      expect((await signIn({}, {}, await sign({ sub: user }))).statusCode).toBe(403);
    });

    it('admits an invitation once, and the same account again after it', async () => {
      const maintainer = (
        await rows("INSERT INTO console.maintainers (name, tailnet_login) VALUES ('i', 'i@x') RETURNING id")
      )[0]?.id;
      await owner.query('INSERT INTO users.invitations (code_hash, created_by) VALUES ($1, $2)', [
        createHash('sha256').update('INVITE-1').digest(),
        maintainer,
      ]);
      expect((await signIn({ inviteCode: 'INVITE-1' }, {}, await sign({ sub: 'did:privy:invited' }))).statusCode).toBe(
        201,
      );
      expect((await signIn({}, {}, await sign({ sub: 'did:privy:invited' }))).statusCode).toBe(201);
      const second = await signIn({ inviteCode: 'INVITE-1' }, {}, await sign({ sub: 'did:privy:late' }));
      expect(second.statusCode).toBe(403);
      expect(await principalOf('did:privy:late')).toBeUndefined();
    });
  });
});

describe('logs', () => {
  it('hold no cookie, token or account id from a whole sign-in', async () => {
    const token = await sign({ sub: 'did:privy:logged' });
    const res = await signIn({ turnstileToken: 'good', inviteCode: 'LOGGED-CODE' }, {}, token);
    const cookie = cookieOf(res);
    await app.inject({ url: '/v1/me', headers: { cookie: `${COOKIE}=${cookie}` } });
    await signIn({ turnstileToken: 'bad' }, {}, token);
    const text = logged.join('\n');
    expect(text.length).toBeGreaterThan(0);
    for (const secret of [cookie, token, 'LOGGED-CODE', 'did:privy:logged', accountSchema.parse(res.json()).id]) {
      expect(text).not.toContain(secret);
    }
  });
});
