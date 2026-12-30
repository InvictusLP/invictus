import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createTestDatabase, startPostgres, type TestDatabase } from '@invictus/db/tests';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SESSION_COOKIE, sha256 } from '../../src/session.ts';
import { defaultAccess } from '../../src/settings.ts';
import { origin, settings, startTypeScript } from './typescript.ts';

const binary = fileURLToPath(
  new URL(
    `../../../../target/debug/examples/console_parity${process.platform === 'win32' ? '.exe' : ''}`,
    import.meta.url,
  ),
);
const device = 'parity';
const access = { ...defaultAccess, ipAllowlist: ['127.0.0.0/8'], perMinute: 1000 };
const token = () => randomBytes(32).toString('base64url');
const viewer = token();
const operator = token();
const ended = token();
let postgres: Awaited<ReturnType<typeof startPostgres>>;
let database: TestDatabase;
let app: Awaited<ReturnType<typeof startTypeScript>>;
let now = new Date();
let base: string;
let stop: (() => Promise<void>) | undefined;

async function restart() {
  await stop?.();
  await app?.close();
  const pool = database.pool({ max: 1 });
  for (const [key, value] of Object.entries({ ...settings, access })) {
    await pool.query(
      'INSERT INTO system.settings(key,value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      [`console.${key}`, value],
    );
  }
  await pool.end();
  app = await startTypeScript(database.pool({ max: 2, options: '-c role=console' }), access, () => now);
  const child = spawn(binary, [], {
    env: { PARITY_DATABASE_URL: database.url, PARITY_ORIGIN: origin },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, 'line'),
    once(child, 'exit').then(() => {
      throw new Error('Rust server exited before listening');
    }),
  ]);
  if (!/^127\.0\.0\.1:\d+$/.test(line)) throw new Error('Unexpected listener');
  base = `http://${line}`;
}
beforeAll(async () => {
  postgres = await startPostgres();
  database = await createTestDatabase(postgres.url);
  const owner = database.pool({ max: 1 });
  for (const [role, secret] of [
    ['viewer', viewer],
    ['operator', operator],
    ['admin', ended],
  ] as const) {
    await owner.query(
      `WITH added AS (INSERT INTO console.maintainers(name,login,role) VALUES ($1,$1||'@example.test',$1) RETURNING id)
 INSERT INTO console.sessions(maintainer_id,token_hash,device_hash,ended_at)
 SELECT id,$2,$3,CASE WHEN $4 THEN now() END FROM added`,
      [role, sha256(secret), sha256(device), secret === ended],
    );
  }
  await restart();
});
afterAll(async () => {
  await stop?.();
  await app?.close();
  await database?.drop();
  await postgres?.stop();
});
const transport = ['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'];
const comparable = (headers: object) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => !transport.includes(k)));

async function same(path: string, status = 200, secret = viewer, value?: unknown, agent = device, source = origin) {
  const headers = {
    'user-agent': agent,
    'x-forwarded-for': '192.0.2.1',
    ...(secret ? { cookie: `${SESSION_COOKIE}=${secret}` } : {}),
    ...(value !== undefined ? { 'content-type': 'application/json', origin: source } : {}),
  };
  const method = value === undefined ? 'GET' : 'POST';
  const body = value === undefined ? undefined : JSON.stringify({ value });
  const before = Date.now();
  const rust = await fetch(base + path, { method, headers, ...(body && { body }) });
  const actual = (await rust.json()) as Record<string, unknown>;
  // Run the real handler at the instant the Rust query used. Never mask or round either response.
  now = new Date();
  if (typeof actual.asOf === 'string') {
    const instant = new Date(actual.asOf);
    expect(instant.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(instant.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    now = instant;
  }
  const ts = await app.inject({ url: path, method, headers, ...(body && { payload: body }) });
  const route = path.split('?')[0];
  expect(ts.statusCode, route).toBe(status);
  expect(rust.status, route).toBe(status);
  expect(comparable(Object.fromEntries(rust.headers.entries())), route).toEqual(comparable(ts.headers));
  const expected = ts.json<Record<string, unknown>>();
  if (path === lookup && status === 200 && expected.state === 'exact') {
    // The seed holds a PostgreSQL date. Node treats it as local midnight, so the
    // reference can move it to the previous day when converting to UTC.
    const { listedOn: tsDate, ...tsFields } = expected;
    const { listedOn: rustDate, ...rustFields } = actual;
    expect(tsDate).toBe(new Date(2024, 0, 2).toISOString().slice(0, 10));
    expect(rustDate).toBe('2024-01-02');
    expect(isDeepStrictEqual(rustFields, tsFields), route).toBe(true);
  } else {
    expect(isDeepStrictEqual(actual, expected), `${route} response differs`).toBe(true);
  }
  return expected;
}
const lookup = `/sanctions/lookup?address=0x${'01'.repeat(20)}`;
const paths = [
  '/me',
  '/maintainers',
  '/overview',
  '/access/invitations',
  '/access/rules',
  '/analytics/signups',
  '/announcements',
  '/banners',
  '/settings',
  '/settings/console.analytics/history',
  '/deliveries',
  '/explorers',
  '/flags',
  '/health',
  '/hooks',
  '/integrity/checks',
  '/integrity/checks/1/mismatches',
  '/operations/stuck',
  '/queues',
  '/sanctions',
  lookup,
  '/screenings',
  '/suspensions',
  '/token-lists/verified',
  '/traders',
  '/audit',
  '/audit/verify',
];
const authorized = (path: string) => (path.startsWith('/audit') ? operator : viewer);
it('fails closed when the console role cannot see sanctions', async () => {
  const headers = { 'user-agent': device, cookie: `${SESSION_COOKIE}=${viewer}` };
  for (const path of ['/sanctions', lookup]) {
    const ts = await app.inject({ url: path, headers });
    expect(ts.statusCode).toBe(500);
    const rust = await fetch(base + path, { headers });
    expect(rust.status).toBe(503);
    expect(await rust.json()).toEqual({ type: 'about:blank', status: 503, title: 'Unavailable' });
  }
  // 0016_grants.ts grants this read to api only. Until a console migration is approved,
  // exercise the intended column grant only on this disposable database.
  await database
    .pool({ max: 1 })
    .query('GRANT SELECT (vm,address,list_entry,listed_on,refreshed_at) ON compliance.sanctioned_addresses TO console');
});
it('compares empty reads and unavailable data', async () => {
  await same('/livez', 200, '');
  await same('/readyz', 200, '');
  for (const path of paths) await same(path, 200, authorized(path));
});
it('loads rows for every module', async () => {
  await database.pool({ max: 1 }).query(await readFile(new URL('./seed.sql', import.meta.url), 'utf8'));
});
it.each(paths.map((path) => ({ path, route: path.split('?')[0] })))(
  'compares $route with rows and without an open session',
  async ({ path }) => {
    await same(path, 200, authorized(path));
    await same(path, 401, '');
    await same(path, 401, ended);
  },
);
// Never report a malformed account as clear. The reference truncates invalid hex and pads short base58.
it.each([
  { vm: 'evm', address: `0x${'g'.repeat(40)}` },
  { vm: 'svm', address: '2'.repeat(32) },
])('rejects a malformed $vm account', async ({ address }) => {
  const url = `/sanctions/lookup?address=${address}`;
  const headers = { 'user-agent': device, cookie: `${SESSION_COOKIE}=${viewer}` };
  const ts = await app.inject({ url, headers });
  expect(ts.statusCode).toBe(200);
  expect(ts.json().listed).toBe(false);
  const rust = await fetch(base + url, { headers });
  expect(rust.status).toBe(400);
  expect(await rust.json()).toEqual({ type: 'about:blank', status: 400, title: 'Bad request' });
});

it.each(['idle', 'expired', 'removed'])('rejects a session when %s without touching it', async (reason) => {
  const owner = database.pool({ max: 1 });
  const secret = token();
  const hash = sha256(secret);
  const started = new Date(
    Date.now() - (reason === 'expired' ? access.sessionAbsoluteMs : access.sessionIdleMs) - 60000,
  );
  const active = reason === 'idle' ? started : new Date();
  await owner.query(
    `WITH added AS (
       INSERT INTO console.maintainers(name, login, role, removed_at)
       VALUES ($1, $1||'@example.test', 'viewer', CASE WHEN $2 THEN now() END) RETURNING id
     )
     INSERT INTO console.sessions(maintainer_id, token_hash, device_hash, started_at, last_active_at)
     SELECT id, $3, $4, $5, $6 FROM added`,
    [reason, reason === 'removed', hash, sha256(device), started, active],
  );
  await same('/me', 401, secret);
  const result = await owner.query(
    'SELECT last_active_at = $1 AS unchanged FROM console.sessions WHERE token_hash = $2',
    [active, hash],
  );
  expect(result.rows[0]?.unchanged).toBe(true);
});
it('allows concurrent page reads on one active device', async () => {
  await Promise.all(['/me', '/settings', '/flags'].map((path) => same(path)));
});
it('compares role, device, filters and input refusals', async () => {
  await same('/audit', 403);
  await same('/audit/verify', 403);
  await same('/me', 401, viewer, undefined, 'different');
  await same('/audit?action=read.test&subject=test', 200, operator);
  await same('/audit?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z', 400, operator);
  await same('/hooks?review=allowed');
  await same('/traders?status=paused');
  await same('/suspensions?open=false');
  await same(`/sanctions/lookup?address=${'1'.repeat(32)}`);
  for (const path of [
    '/hooks?review=x',
    '/traders?limit=101',
    '/suspensions?open=0',
    '/screenings?cursor=x',
    '/settings/bad/history',
    '/sanctions/lookup?address=x',
  ])
    await same(path, 400);
  for (const path of ['/integrity/checks/0/mismatches', '/token-lists/missing']) await same(path, 404);
});
it.each(['/screenings', '/suspensions', '/traders', '/audit'])('follows the TypeScript cursor on %s', async (path) => {
  const first = await same(`${path}?limit=1`, 200, authorized(path));
  const cursor = first.nextCursor ?? first.next;
  expect(typeof cursor).toBe('string');
  await same(`${path}?limit=1&cursor=${cursor}`, 200, authorized(path));
});
it('keeps both screening hits within the same millisecond across pages', async () => {
  await database.pool({ max: 1 }).query(`
    INSERT INTO compliance.screenings(vm,address,purpose,matched,checked_at)
    SELECT 'evm',decode(repeat('03',20),'hex'),'recipient',true,date_trunc('second',now())+n*interval '1 microsecond'
    FROM generate_series(1,2) n`);
  const headers = { 'user-agent': device, cookie: `${SESSION_COOKIE}=${viewer}` };
  const first = await same('/screenings?limit=1');
  const url = `/screenings?limit=1&cursor=${first.nextCursor}`;
  const ts = await app.inject({ url, headers });
  const rust = await fetch(base + url, { headers });
  const expected = await database
    .pool({ max: 1 })
    .query('SELECT id FROM compliance.screenings WHERE matched ORDER BY checked_at DESC,id DESC OFFSET 1 LIMIT 1');
  expect(ts.json().items[0]?.id === expected.rows[0].id).toBe(false);
  expect(((await rust.json()) as { items: { id: string }[] }).items[0]?.id === expected.rows[0].id).toBe(true);
});
it('compares configuration previews and refuses other origins', async () => {
  await same('/settings/console.health/check', 401, '', {});
  await same('/settings/console.health/check', 401, ended, {});
  for (const [key, value] of Object.entries(settings)) await same(`/settings/console.${key}/check`, 200, viewer, value);
  for (const value of [
    { ...access, perMinute: 15 },
    { ...access, perMinute: 0 },
    { ...access, ipAllowlist: ['127.0.0.1/08'] },
    { ...access, sessionIdleMs: 60001, sessionAbsoluteMs: 60000 },
    {},
    null,
  ])
    await same('/settings/console.access/check', 200, viewer, value);
  await same('/settings/other.key/check', 422, viewer, {});
  await same('/settings/console.health/check', 403, viewer, {}, device, 'https://other.example.test');
});
it('refuses an address outside the list and an exhausted rate window', async () => {
  access.ipAllowlist = ['192.0.2.0/24'];
  await restart();
  for (const path of paths) await same(path, 403, authorized(path));
  await same('/settings/console.health/check', 403, viewer, {});
  access.ipAllowlist = [];
  await restart();
  await same('/me', 403);
  access.ipAllowlist = ['127.0.0.1'];
  access.perMinute = 1;
  await restart();
  await same('/me');
  await same('/me', 429);
});
