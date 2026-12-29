import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { webOrigin } from '../fakes/services.ts';
import { tokenHash } from './seed.ts';
import { askRust, cookie, startRust } from './servers.ts';

/**
 * What only Rust does: it asks `users.sessions` itself, where TypeScript asks a copy in Redis. Its answers to a live, an
 * ended and an unknown cookie are compared by the other tests; here is when a session is which.
 */
let database: TestDatabase;
let owner: pg.Pool;
let rust: Awaited<ReturnType<typeof startRust>>;
let made = 0;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  await owner.query(`INSERT INTO system.settings (key, value) VALUES ('api.account', '{"open": true, "consents": []}')
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  rust = await startRust(database.url, { wallets: {}, logins: {} });
});

afterAll(async () => {
  await rust?.stop();
  await owner?.end();
  await database?.drop();
});

type Times = { created?: string; seen?: string };
/** An account with one session, made and last seen so long ago. */
async function open({ created = '0', seen = '0' }: Times = {}) {
  made += 1;
  const token = `token-${made}`;
  const { rows } = await owner.query<{ id: string }>(
    'INSERT INTO users.principals (privy_user_id) VALUES ($1) RETURNING id',
    [`did:${made}`],
  );
  const principal = rows[0]?.id as string;
  await owner.query(
    `INSERT INTO users.sessions (principal_id, token_hash, created_at, last_active_at)
     VALUES ($1, decode($2, 'hex'), now() - $3::interval, now() - $4::interval)`,
    [principal, tokenHash(token), created, seen],
  );
  return { principal, token };
}
const ask = async (token: string) => {
  const { status, body, headers } = await askRust(rust.port, '/v1/me/profile', { headers: cookie(token) });
  return { status, code: (body as { code?: string }).code, cleared: headers['set-cookie'] !== undefined };
};
const ended = { status: 401, code: 'session_ended', cleared: true };
const live = { status: 200, code: undefined, cleared: false };
const stored = async (token: string) =>
  (
    await owner.query<{ revoked: boolean; ago: number }>(
      `SELECT revoked_at IS NOT NULL AS revoked, extract(epoch FROM now() - last_active_at)::int AS ago
       FROM users.sessions WHERE token_hash = decode($1, 'hex')`,
      [tokenHash(token)],
    )
  ).rows[0];

describe('a session', () => {
  it.each([
    [{ seen: '6 days 23 hours', created: '29 days' }, live],
    [{ seen: '7 days 1 minute', created: '8 days' }, ended],
    [{ created: '30 days 1 minute' }, ended],
  ])('ends at its idle and its absolute limit: %o', async (times, expected) => {
    const { token } = await open(times);
    expect(await ask(token)).toEqual(expected);
  });

  it('is seen at most once a minute, and an ended one never', async () => {
    const [recent, due, over] = [
      await open({ seen: '50 seconds', created: '1 day' }),
      await open({ seen: '2 minutes', created: '1 day' }),
      await open({ seen: '8 days', created: '9 days' }),
    ];
    for (const { token } of [recent, due, over]) await ask(token);
    expect((await stored(recent.token))?.ago).toBeGreaterThanOrEqual(50);
    expect((await stored(due.token))?.ago).toBeLessThan(50);
    expect((await stored(over.token))?.ago).toBeGreaterThan(86_400);
  });

  it('is refused from the moment another process ends it', async () => {
    const { token } = await open();
    expect(await ask(token)).toEqual(live);
    await owner.query("UPDATE users.sessions SET revoked_at = now() WHERE token_hash = decode($1, 'hex')", [
      tokenHash(token),
    ]);
    expect(await ask(token)).toEqual(ended);
  });

  it.each([
    ['is not active', "UPDATE users.principals SET status = 'suspended' WHERE id = $1"],
    [
      'holds a sanctioned address',
      `WITH w AS (INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin)
         VALUES ($1, 'evm', decode(repeat('ee', 20), 'hex'), 'linked', 'linked') RETURNING vm, address)
       INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at) SELECT vm, address, 'test', now() FROM w`,
    ],
  ])('ends with all others of an account that %s, when it is next seen', async (_what, refuse) => {
    const { principal, token } = await open({ seen: '2 minutes', created: '1 day' });
    await owner.query(
      "INSERT INTO users.sessions (principal_id, token_hash) VALUES ($1, sha256(convert_to($2 || '-other', 'UTF8')))",
      [principal, token],
    );
    await owner.query(refuse, [principal]);
    expect(await ask(token)).toEqual(ended);
    expect(await ask(`${token}-other`)).toEqual(ended);
    expect((await stored(token))?.revoked).toBe(true);
  });
});

const signIn = (user: string, carried?: string) =>
  askRust(rust.port, '/v1/session', {
    method: 'POST',
    headers: {
      ...{ origin: webOrigin, 'content-type': 'application/json', 'idempotency-key': `sign-in-${user}` },
      ...(carried !== undefined && cookie(carried)),
    },
    body: JSON.stringify({ privyToken: user, turnstileToken: 'passed' }),
  });
const given = ({ headers }: Awaited<ReturnType<typeof signIn>>) =>
  /^__Host-invictus_session=([\w-]{43});/.exec(String((headers['set-cookie'] as string[] | undefined)?.[0]))?.[1] ?? '';

describe('a sign-in', () => {
  it('needs no invitation once access is open, and its cookie is the session', async () => {
    const answer = await signIn('did:new');
    expect(answer.status).toBe(201);
    expect(await ask(given(answer))).toEqual(live);
  });

  it('gives another session each time and ends the one it came with', async () => {
    const first = given(await signIn('did:again'));
    const next = given(await signIn('did:again', first));
    expect(next).not.toBe(first);
    expect(await ask(first)).toEqual(ended);
    expect(await ask(next)).toEqual(live);
  });

  it('makes one account of first sign-ins that arrive together', async () => {
    const answers = await Promise.all(Array.from({ length: 4 }, () => signIn('did:together')));
    expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    expect(new Set(answers.map(({ body }) => (body as { id: string }).id)).size).toBe(1);
    expect(new Set(answers.map(given)).size).toBe(4);
  });
});
