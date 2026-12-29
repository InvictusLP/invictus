import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, startPostgres, type TestDatabase } from '@invictus/db/tests';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { webOrigin } from '../fakes/services.ts';
import { FULL, seed, tokenHash } from './seed.ts';
import { askRust, cookie } from './servers.ts';

/**
 * The deployed binary itself, over TLS, with the logins of a deployment: `readonly` for what is public and `api` for
 * accounts. The other tests give one role to all.
 */
const BINARY = fileURLToPath(
  new URL(`../../../../target/debug/invictus-api${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url),
);
const [READER, WRITER, OUTSIDER] = ['readonly', 'api', 'two_roles'];
const PASSWORD = randomUUID();

let folder: string;
/** A cluster of its own: its TLS and its logins are the whole cluster's. */
let cluster: Awaited<ReturnType<typeof startPostgres>>;
let database: TestDatabase;
let owner: pg.Pool;
let started: ChildProcess[] = [];

const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: folder, stdio: 'pipe' });

/** A CA, and a certificate of it for `localhost`. */
function certify(): void {
  writeFileSync(join(folder, 'leaf.cnf'), 'subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\n');
  writeFileSync(
    join(folder, 'req.cnf'),
    '[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n',
  );
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-config', 'req.cnf'];
  for (const ca of ['ca', 'other']) {
    const to = ['-keyout', `${ca}.key`, '-out', `${ca}.pem`];
    openssl('req', '-x509', ...key, '-extensions', 'ca', '-subj', `/CN=${ca}`, '-days', '1', ...to);
  }
  openssl('req', ...key, '-subj', '/CN=localhost', '-keyout', 'server.key', '-out', 'server.csr');
  const signer = ['-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-extfile', 'leaf.cnf'];
  openssl('x509', '-req', '-in', 'server.csr', ...signer, '-days', '1', '-out', 'server.pem');
}

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'invictus-runtime-'));
  certify();
  writeFileSync(join(folder, 'password'), `${PASSWORD}\n`);
  cluster = await startPostgres();
  database = await createTestDatabase(cluster.url);
  owner = database.pool({ max: 1 });
  // The server writes its own certificate, and takes it without a restart.
  for (const [setting, name] of [
    ['ssl_cert_file', 'server.pem'],
    ['ssl_key_file', 'server.key'],
  ]) {
    const text = readFileSync(join(folder, name as string)).toString('base64');
    const path = `/tmp/${name}`;
    await owner.query(`COPY (SELECT '${text}') TO PROGRAM 'umask 077; base64 -d > ${path}'`);
    await owner.query(`ALTER SYSTEM SET ${setting} = '${path}'`);
  }
  await owner.query('ALTER SYSTEM SET ssl = on');
  await owner.query('SELECT pg_reload_conf()');
  const name = new URL(database.url).pathname.slice(1);
  await owner.query(`
    REVOKE TEMPORARY ON DATABASE ${name} FROM PUBLIC;
    ALTER ROLE ${READER} LOGIN PASSWORD '${PASSWORD}';
    ALTER ROLE ${WRITER} LOGIN PASSWORD '${PASSWORD}';
    CREATE ROLE ${OUTSIDER} LOGIN PASSWORD '${PASSWORD}' IN ROLE api, worker;`);
  await seed(owner);
  await owner.query("INSERT INTO users.sessions (principal_id, token_hash) VALUES ($1, decode($2, 'hex'))", [
    FULL,
    tokenHash('one'),
  ]);
});

// Each holds more than ten connections, and a cluster has a hundred.
afterEach(async () => {
  const running = started.filter((child) => child.exitCode === null && child.signalCode === null);
  started = [];
  await Promise.all(
    running.map(async (child) => {
      const gone = once(child, 'exit');
      child.kill('SIGKILL');
      await gone;
    }),
  );
});

afterAll(async () => {
  await owner?.end();
  await database?.drop();
  await cluster?.stop();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

type Started = { child: ChildProcess; port: number; health: number };

/** Runs the binary until it listens; a refusal to start is thrown with what it said last. */
async function start(changes: Record<string, string | undefined> = {}): Promise<Started> {
  const url = new URL(database.url);
  const { PATH, SystemRoot } = process.env;
  const child = spawn(BINARY, [], {
    env: {
      ...{ PATH, SystemRoot },
      INVICTUS_PUBLIC_PORT: '0',
      HEALTH_HOST: '127.0.0.1',
      HEALTH_PORT: '0',
      INVICTUS_PUBLIC_WEB_ORIGIN: webOrigin,
      INVICTUS_PUBLIC_DB_HOST: 'localhost',
      INVICTUS_PUBLIC_DB_HOSTADDR: '127.0.0.1',
      INVICTUS_PUBLIC_DB_PORT: url.port,
      INVICTUS_PUBLIC_DB_DATABASE: url.pathname.slice(1),
      INVICTUS_PUBLIC_DB_USER: READER,
      INVICTUS_PUBLIC_DB_PASSWORD_FILE: join(folder, 'password'),
      INVICTUS_PUBLIC_DB_CA_FILE: join(folder, 'ca.pem'),
      INVICTUS_PUBLIC_DB_CA_SHA256: createHash('sha256')
        .update(readFileSync(join(folder, 'ca.pem')))
        .digest('hex'),
      INVICTUS_PUBLIC_WRITER_USER: WRITER,
      INVICTUS_PUBLIC_WRITER_PASSWORD_FILE: join(folder, 'password'),
      API_TRUST_PROXY: '127.0.0.1',
      ...changes,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started = [...started, child];
  const listening = (async (): Promise<Started> => {
    const ports: Record<string, number> = {};
    for await (const line of createInterface({ input: child.stdout })) {
      const [, name, port] = /^invictus-api (\w+) listener 127\.0\.0\.1:(\d+)$/.exec(line) ?? [];
      if (name) ports[name] = Number(port);
      if (ports.public && ports.private) return { child, port: ports.public, health: ports.private };
    }
    return new Promise<never>(() => {});
  })();
  let said = '';
  child.stderr.on('data', (chunk: Buffer) => (said += chunk));
  // Its last word is why it stopped; before that it may warn of a setting.
  const stopped = once(child, 'close').then(() => Promise.reject(new Error(said.trim().split('\n').at(-1))));
  // Later it is stopped by the test.
  stopped.catch(() => undefined);
  return Promise.race([listening, stopped]);
}
const check = (health: number) =>
  spawnSync(BINARY, ['check'], { env: { SystemRoot: process.env.SystemRoot, HEALTH_PORT: String(health) } }).status;

const POOL = `/v1/pools/base/uniswap/v3/base/0x${'1'.padStart(40, '0')}`;
/** A read of each table's grant: what is public, and what is an account's. */
const PUBLIC = [
  ...['/v1/network', '/v1/rates', '/v1/announcements', '/v1/tokens?chain=base', '/v1/search?q=usdc', '/v1/pools'],
  ...['/v1/pools/facets?chain=base', POOL, `${POOL}/stats`, `${POOL}/analytics`, `${POOL}/depth`],
  ...[`${POOL}/candles?interval=1h&unit=quote`, `${POOL}/candles?interval=1s&unit=usd`],
];
const OWN = [
  ...['', '/settings', '/profile', '/sessions', '/wallets', '/alerts', '/inbox', '/positions', '/portfolio/summary'],
  ...[
    '/portfolio/performance',
    '/portfolio/history?cursor=0',
    '/portfolio/calendar?month=2026-01',
    '/rewards/referred',
  ],
  ...['/rewards/claims', '/handles/check?kind=username&value=free_name'],
].map((path) => `/v1/me${path}`);

describe('the deployed binary', () => {
  it.each([
    ['what is public', PUBLIC, {}],
    ['an account', [...OWN, '/v1/operations'], cookie('one')],
  ])('may read all of %s', async (_what, paths, headers) => {
    const { port } = await start();
    const answers: [string, number][] = [];
    for (const path of paths) answers.push([path, (await askRust(port, path, { headers })).status]);
    expect(answers).toEqual(paths.map((path) => [path, 200]));
  });

  it('serves an account through the login that may, and names the client its proxy saw', async () => {
    const { port } = await start();
    expect((await askRust(port, '/v1/me/profile')).status).toBe(401);
    const profile = await askRust(port, '/v1/me/profile', { headers: cookie('one') });
    expect([profile.status, profile.body]).toMatchObject([200, { username: 'lp_maxi' }]);
    const signIn = await askRust(port, '/v1/session', {
      method: 'POST',
      headers: { origin: webOrigin, 'content-type': 'application/json', 'idempotency-key': 'no-vendor-here' },
      body: JSON.stringify({ privyToken: 'x', turnstileToken: 'x' }),
    });
    expect([signIn.status, signIn.body]).toMatchObject([503, { code: 'sign_in_unavailable' }]);
    const ended = await askRust(port, '/v1/session', {
      method: 'DELETE',
      headers: { origin: webOrigin, 'x-forwarded-for': '1.1.1.1, 203.0.113.7', ...cookie('one') },
    });
    expect(ended.status).toBe(204);
    const { rows } = await owner.query('SELECT host(ip) AS ip FROM audit.ips');
    expect(rows).toEqual([{ ip: '203.0.113.7' }]);
    expect((await askRust(port, '/v1/me/profile', { headers: cookie('one') })).status).toBe(401);
  });

  it('tells its supervisor alone whether it is ready', async () => {
    const { port, health } = await start();
    for (const path of ['/livez', '/readyz']) {
      expect((await askRust(health, path)).status).toBe(204);
      expect((await askRust(port, path)).status).toBe(404);
    }
    expect(check(health)).toBe(0);
    expect(check(port)).toBe(1);
  });

  it('reads over ten connections, and opens them again when the database ends them', async () => {
    const { port, health } = await start();
    const open = async () => {
      const { rows } = await owner.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND application_name = '' AND datname = current_database()",
        [READER],
      );
      return rows[0]?.n as number;
    };
    const before = await open();
    expect(before).toBeGreaterThanOrEqual(10);
    await owner.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = ANY($1)', [
      [READER, WRITER],
    ]);
    await expect.poll(async () => (await askRust(health, '/readyz')).status, { timeout: 15_000 }).toBe(204);
    await expect.poll(open, { timeout: 15_000 }).toBe(before);
    const answers = await Promise.all(
      Array.from({ length: 30 }, (_, i) => askRust(port, `/v1/search?limit=${1 + (i % 20)}`)),
    );
    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([200]));
    expect((await askRust(port, '/v1/me/profile')).status).toBe(401);
  });

  // Windows has no signal that asks a process to stop.
  it.skipIf(process.platform === 'win32')('stops when it is asked to', async () => {
    const { child, health } = await start();
    const closed = once(child, 'exit');
    child.kill('SIGTERM');
    expect(await closed).toEqual([0, null]);
    expect(check(health)).toBe(1);
  });

  it('serves what is public alone when no writer is named', async () => {
    const { port, health } = await start({ INVICTUS_PUBLIC_WRITER_USER: undefined });
    expect((await askRust(health, '/readyz')).status).toBe(204);
    expect((await askRust(port, '/v1/me/profile', { headers: cookie('one') })).status).toBe(501);
  });

  const other = () => readFileSync(join(folder, 'other.pem'));
  it.each<[string, string, () => Record<string, string | undefined>]>([
    ['a writer in another role too', 'account database', () => ({ INVICTUS_PUBLIC_WRITER_USER: OUTSIDER })],
    ['a writer that is the reader', 'account database', () => ({ INVICTUS_PUBLIC_WRITER_USER: READER })],
    ['a reader that may write', 'readonly database', () => ({ INVICTUS_PUBLIC_DB_USER: WRITER })],
    ['a certificate for another name', 'readonly database', () => ({ INVICTUS_PUBLIC_DB_HOST: 'elsewhere' })],
    [
      'a certificate of another CA',
      'readonly database',
      () => ({
        INVICTUS_PUBLIC_DB_CA_FILE: join(folder, 'other.pem'),
        INVICTUS_PUBLIC_DB_CA_SHA256: createHash('sha256').update(other()).digest('hex'),
      }),
    ],
    ['a CA that is not the pinned one', 'settings', () => ({ INVICTUS_PUBLIC_DB_CA_FILE: join(folder, 'other.pem') })],
    ['no proxy named', 'settings', () => ({ API_TRUST_PROXY: undefined })],
    ['half of a vendor', 'settings', () => ({ PRIVY_APP_ID: 'app' })],
    ['a libpq variable', 'settings', () => ({ PGSSLMODE: 'disable' })],
  ])('does not start with %s', async (_what, reason, changes) => {
    await expect(start(changes())).rejects.toThrow(new RegExp(`^invictus-api: .*${reason}`));
  });
});
