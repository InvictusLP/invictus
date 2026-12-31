import { createHash } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { base58 } from '@invictus/protocols';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { canonical } from '../../src/http/cache.ts';
import { webOrigin } from '../fakes/services.ts';
import type { PORTED_WRITES } from './coverage.ts';
import { EMPTY, FULL, OTHER, seed, tokenHash } from './seed.ts';
import {
  type Answer,
  agreed,
  askRust,
  askTypeScript,
  cookie,
  signIn,
  startRust,
  startTypeScript,
  type Vendor,
} from './servers.ts';

/** Accounts the seed gives a row and nothing else. */
const [THIRD, FOURTH] = ['103', '104'].map((n) => `0190a0b0-0000-7000-8000-000000000${n}`) as [string, string];

/** The principal of each session: `b` and `c` are two more sessions of the full account. */
const SESSIONS = {
  ...Object.fromEntries(['full', 'b', 'c'].map((token) => [tokenHash(token), FULL])),
  [tokenHash('empty')]: EMPTY,
  [tokenHash('other')]: OTHER,
  [tokenHash('third')]: THIRD,
  [tokenHash('fourth')]: FOURTH,
  [tokenHash('ended')]: '',
};
const MAX_BODY = 4096;
const RULES = 14;
/** The body of the write that another call is running. */
const RUNNING = { username: 'still_running' };

const evmWallet = (id: string, address: string, origin?: 'created' | 'imported') => ({
  ...{ id, family: 'evm' as const, address },
  ...(origin && { origin }),
});
const hexOf = (byte: string) => `0x${byte.repeat(20)}`;
const [EVM, IMPORTED] = [hexOf('c3'), hexOf('c4')];

/** What the vendor lists for each user the accounts below sign in as. */
const VENDOR: Vendor = {
  wallets: {
    'did:empty': [
      evmWallet('pw-evm', EVM, 'created'),
      { id: 'pw-solana', family: 'solana', address: base58(Buffer.alloc(32, 0xc5)), origin: 'created' },
      evmWallet('pw-import', IMPORTED),
      evmWallet('pw-said-imported', hexOf('c1'), 'imported'),
      evmWallet('pw-not-an-address', '0x12', 'created'),
      evmWallet('pw-held', hexOf('a3'), 'created'),
      evmWallet('privy-1', hexOf('c2'), 'created'),
    ],
    'did:third': Array.from({ length: 6 }, (_, i) => evmWallet(`pw-third-${i}`, hexOf(`d${i}`), 'created')),
  },
  logins: {
    'did:full': [
      { provider: 'google', subject: 'google-subject' },
      { provider: 'wallet', subject: '0xnew' },
    ],
    'did:empty': [
      { provider: 'google', subject: 'google-of-empty' },
      { provider: 'wallet', subject: '0xnew' },
    ],
  },
};

/** Two copies of one seeded database: a write cannot be sent to one twice. */
let databases: TestDatabase[] = [];
let owners: [typescript: pg.Pool, rust: pg.Pool];
let redis: Redis;
let app: FastifyInstance;
let rust: Awaited<ReturnType<typeof startRust>>;
/** Every text the seed stored: an id that is not here was made by a write. */
let seeded: string;

beforeAll(async () => {
  const url = inject('databaseUrl');
  const first = await createTestDatabase(url);
  databases = [first];
  const owner = first.pool({ max: 1 });
  await seed(owner);
  await arrange(owner);
  // A store of its own: these sessions end, and those of the reads must not.
  redis = new Redis(inject('redisUrl'), { db: 1 });
  await signIn(owner, redis, SESSIONS, EMPTY);
  seeded = JSON.stringify(await tables(owner));
  const template = new URL(first.url).pathname.slice(1);
  await owner.end();
  databases = [first, await createTestDatabase(url, template)];
  owners = databases.map((database) => database.pool({ max: 1 })) as typeof owners;
  app = await startTypeScript(first.pool({ max: 4, options: '-c role=api' }), redis, VENDOR);
  rust = await startRust((databases[1] as TestDatabase).url, VENDOR);
});

afterAll(async () => {
  await rust?.stop();
  await app?.close();
  redis?.disconnect();
  await Promise.all(databases.map((database) => database.drop()));
});

/** What only the writes meet: a wallet an operation holds, one it no longer holds, and a write still running. */
async function arrange(owner: pg.Pool): Promise<void> {
  const settings = {
    'api.runtime': { drainTimeoutMs: 25_000, maxBodyBytes: MAX_BODY },
    'api.alerts': { maxRules: RULES },
    'api.account': {
      // Closed, so that what lets an account in is seen; an open door is in `sessions.test.ts`.
      open: false,
      consents: [
        { kind: 'terms', version: '2026-01', url: '/legal/terms' },
        { kind: 'risk', version: '2026-01', url: '/legal/risk' },
      ],
    },
  };
  for (const [key, value] of Object.entries(settings))
    await owner.query(
      'INSERT INTO system.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
      [key, JSON.stringify(value)],
    );
  await owner.query(`
    INSERT INTO execution.nonces (wallet_id, chain_no, principal_id, next_nonce, locked_by_operation_id, locked_until) VALUES
      ('0190a0b0-0000-7000-8000-0000000000a5', 1, '${FULL}', 1, '0190a0b0-0000-7000-8000-000000000301', now() + interval '1 hour'),
      ('0190a0b0-0000-7000-8000-0000000000a4', 1, '${FULL}', 1, '0190a0b0-0000-7000-8000-000000000302', now() - interval '1 minute');
    INSERT INTO users.identities (principal_id, provider, subject) VALUES ('${THIRD}', 'telegram', 'linked');
    UPDATE users.principals p SET privy_user_id = v.did
      FROM (VALUES ('${FULL}', 'did:full'), ('${EMPTY}', 'did:empty'), ('${THIRD}', 'did:third')) v (id, did) WHERE p.id = v.id::uuid;
    UPDATE execution.operations SET review_hash = decode(repeat('5e', 32), 'hex') WHERE public_id IN ('operation-0009', 'not-your-review');
    INSERT INTO users.step_ups (public_id, principal_id, action, digest, challenge, expires_at, verified_at) VALUES
      ('step-expired', '${EMPTY}', 'export-key', decode(repeat('00', 32), 'hex'), 'x', now() - interval '1 second', NULL),
      ('step-too-old', '${EMPTY}', 'import-wallet', sha256(convert_to('import-wallet:pw-import', 'UTF8')), 'x', now(), now() - interval '2 minutes'),
      ('step-answered', '${EMPTY}', 'import-wallet', sha256(convert_to('import-wallet:pw-import', 'UTF8')), 'x', now(), now() + interval '1 hour'),
      ('step-of-another', '${EMPTY}', 'import-wallet', sha256(convert_to('import-wallet:pw-other', 'UTF8')), 'x', now(), now() + interval '1 hour'),
      ('step-of-export', '${EMPTY}', 'export-key', sha256(convert_to('import-wallet:pw-import', 'UTF8')), 'x', now(), now()),
      ('step-of-full', '${FULL}', 'import-wallet', sha256(convert_to('import-wallet:pw-import', 'UTF8')), 'x', now(), now());
    INSERT INTO alert.rules (principal_id, kind, condition, schema_version)
      SELECT '${FOURTH}', 'new-login', '{}', 1 FROM generate_series(1, ${RULES});
    INSERT INTO users.sessions (principal_id, public_id, token_hash)
      SELECT '${FULL}', 'session-more-' || i, sha256(convert_to('more' || i, 'UTF8')) FROM generate_series(1, 3) i;`);
  await owner.query(`
    INSERT INTO users.principals (privy_user_id, status) VALUES
      ('did:closed', 'closed'), ('did:suspended', 'active'), ('did:lifted', 'active'), ('did:sanctioned', 'active'),
      ('did:banned-evm', 'active'), ('did:banned-solana', 'active'), ('did:banned', 'active'), ('did:watcher', 'active');
    INSERT INTO console.maintainers (name, login) VALUES ('parity', 'parity@example.test');
    INSERT INTO compliance.suspensions (principal_id, reason) SELECT id, 'review' FROM users.principals WHERE privy_user_id = 'did:suspended';
    INSERT INTO compliance.suspensions (principal_id, reason, decision, decided_by, decided_at)
      SELECT p.id, 'review', 'lifted', m.id, now() FROM users.principals p, console.maintainers m WHERE p.privy_user_id = 'did:lifted' AND m.name = 'parity';
    INSERT INTO wallet.wallets (principal_id, vm, address, kind)
      SELECT p.id, w.vm, decode(w.address, 'hex'), 'watch' FROM users.principals p JOIN (VALUES
        ('did:sanctioned', 'evm', repeat('e1', 20)), ('did:banned-evm', 'evm', repeat('e2', 20)),
        ('did:banned-solana', 'svm', repeat('e3', 32))) w (did, vm, address) ON w.did = p.privy_user_id;
    INSERT INTO wallet.wallets (principal_id, vm, address, kind)
      SELECT p.id, 'evm', decode(lpad(to_hex(i), 40, '0'), 'hex'), 'watch' FROM users.principals p, generate_series(1, 2100) i
      WHERE p.privy_user_id = 'did:watcher';
    INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, refreshed_at)
      VALUES ('evm', decode(repeat('e1', 20), 'hex'), 'SDN', now());
    INSERT INTO users.access_rules (effect, subject_kind, subject, created_by)
      SELECT r.effect, r.kind, r.subject, m.id FROM console.maintainers m, (VALUES
        ('allow', 'identity', 'did:full'), ('allow', 'identity', 'did:closed'), ('allow', 'identity', 'did:suspended'),
        ('allow', 'identity', 'did:lifted'), ('allow', 'identity', 'did:sanctioned'), ('allow', 'identity', 'did:banned'),
        ('allow', 'identity', 'did:banned-evm'), ('allow', 'identity', 'did:banned-solana'), ('allow', 'identity', 'did:watcher'),
        ('allow', 'principal', '${THIRD}'), ('ban', 'identity', 'did:banned'), ('ban', 'address', '${hexOf('e2')}'),
        ('ban', 'address', '${base58(Buffer.alloc(32, 0xe3))}'), ('ban', 'address', '0x${(2100).toString(16).padStart(40, '0')}')
      ) r (effect, kind, subject) WHERE m.name = 'parity';
    INSERT INTO users.invitations (code_hash, created_by, expires_at, revoked_at)
      SELECT sha256(convert_to(i.code, 'UTF8')), m.id, i.expires_at, i.revoked_at FROM console.maintainers m, (VALUES
        ('GOOD', NULL::timestamptz, NULL::timestamptz), ('LATE', now() - interval '1 minute', NULL), ('GONE', NULL, now())
      ) i (code, expires_at, revoked_at) WHERE m.name = 'parity';`);
  const body = createHash('sha256').update(canonical(RUNNING)).digest('hex');
  await owner.query(
    `INSERT INTO system.idempotency_keys (principal_id, key, route, request_hash, resource, response_status, expires_at)
     VALUES ($1, 'still-running', $2, $3, '', 0, now() + interval '1 hour'), ($1, 'long-expired', 'x', $3, '', 200, now() - interval '1 hour')`,
    [FULL, USERNAME, createHash('sha256').update(`${USERNAME}\n${body}`).digest()],
  );
}

type Rows = Record<string, Record<string, unknown>[]>;

/** Every row of what an account owns. A key let go after a refusal is one that expired. */
async function tables(owner: pg.Pool): Promise<Rows> {
  const names = await owner.query<{ name: string }>(`
    SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
    WHERE schemaname IN ('alert', 'audit', 'execution', 'portfolio', 'reward', 'settings', 'users', 'wallet')
      OR (schemaname = 'system' AND tablename IN ('idempotency_keys', 'outbox')) ORDER BY 1`);
  const rows: Rows = {};
  for (const { name } of names.rows) {
    // Rust holds no key of a sign-in: a repeat could not be given its cookie.
    const live =
      name === 'system.idempotency_keys' ? "WHERE t.expires_at > now() AND t.route <> 'post /v1/session'" : '';
    const found = await owner.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(t) AS row FROM ${name} t ${live}`,
    );
    // Each moves when a session was last seen on a request of its own choice, at most once a minute.
    rows[name] = found.rows.map(({ row: { last_active_at: _seen, ...row } }) => {
      const ofText = `\\x${createHash('sha256').update(String(row.challenge)).digest('hex')}`;
      return row.digest === ofText ? { ...row, digest: 'of its challenge' } : row;
    });
  }
  return rows;
}

/** A step-up ends after 60 seconds, so what is near reaches past that. */
const SPANS = [0, 600, 3600, 86_400, 30 * 86_400];
const near = (seconds: number): string | undefined => {
  const span = SPANS.find((after) => Math.abs(seconds - Date.now() / 1000 - after) < 90);
  return span === undefined ? undefined : `now + ${span}`;
};
const MADE = /^(?:[\w-]{8,40}|\\x[0-9a-f]{64}|[0-9a-f]{64})$/;

/**
 * The same value where the two servers cannot agree: the second a write ran in, an id or a secret it made and the
 * chain of hashes over them. All else is left as it is.
 */
function plain(value: unknown, name = ''): unknown {
  if (Array.isArray(value)) return value.map((one) => plain(one));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, plain(one, key)]));
  if (typeof value === 'number') return near(value) ?? value;
  if (typeof value !== 'string') return value;
  if (/^\d{4}-\d\d-\d\dT[\d:.]+\+00:00$/.test(value)) return near(Date.parse(value) / 1000) ?? value;
  if (name === 'code' && /^[0-9A-Z]{8}$/.test(value)) return 'made';
  if (value.startsWith('__Host-')) return value.replace(/=[\w-]{43};/, '=made;');
  if (name === 'challenge') return value.replace(/^nonce: [0-9a-f]{32}$/m, 'nonce: made');
  const isId =
    /^(?:id|public_id|wallet_id|subject|challengeId|stepUpId|code_hash|hash|prev_hash|token_hash|principal_id|actor_id|used_by)$/.test(
      name,
    );
  return isId && MADE.test(value) && !seeded.includes(JSON.stringify(value).slice(1, -1)) ? 'made' : value;
}

/** The rows of one side that the other does not have, table by table. */
function onlyIn(rows: Rows, other: Rows): Record<string, string[]> {
  const texts = (all: Rows, name: string) => (all[name] ?? []).map((row) => JSON.stringify(plain(row))).sort();
  const extra = Object.keys(rows).map((name): [string, string[]] => {
    const left = texts(other, name);
    return [name, texts(rows, name).filter((text) => left.splice(left.indexOf(text) >>> 0, 1).length === 0)];
  });
  return Object.fromEntries(extra.filter(([, all]) => all.length > 0));
}

type Step = {
  /** The session it is sent with; `null` for none. */
  as?: string | null;
  to: string;
  status: number;
  /** The code of the refusal. */
  code?: string;
  json?: unknown;
  /** The bytes, in place of `json`. */
  raw?: string;
  /** The idempotency key; one of its own when not given, `null` for none. */
  key?: string | null;
  headers?: Record<string, string>;
  /** Keeps the id of the answer under this name, for `{name}` in a later step. */
  keep?: string;
};

const made: [Record<string, string>, Record<string, string>] = [{}, {}];
let sent = 0;

async function send(step: Step): Promise<Answer> {
  sent += 1;
  const {
    as = 'full',
    key = `step-key-${sent}`,
    raw = step.json === undefined ? undefined : JSON.stringify(step.json),
  } = step;
  const [method, path] = step.to.split(' ') as ['POST', string];
  const fill = (text: string, side: 0 | 1) => text.replace(/\{(\w+)\}/g, (_, name) => made[side][name] ?? `{${name}}`);
  const ask = {
    method,
    headers: {
      origin: webOrigin,
      ...(as !== null && cookie(as)),
      ...(raw !== undefined && { 'content-type': 'application/json' }),
      ...(key !== null && { 'idempotency-key': key }),
      ...step.headers,
    },
    body: raw,
  };
  const [typescript, answered] = await Promise.all([
    askTypeScript(app, fill(path, 0), ask),
    askRust(rust.port, fill(path, 1), ask),
  ]);
  const what = `${step.to} ${raw?.slice(0, 200) ?? ''}`;
  expect(plain(agreed(answered)), what).toEqual(plain(agreed(typescript)));
  expect(typescript.status, what).toBe(step.status);
  if (step.code) expect(typescript.body, what).toMatchObject({ code: step.code });
  expect(answered.headers.vary, what).toContain('Origin');
  if (step.keep)
    for (const [side, { body }] of [typescript, answered].entries())
      (made[side] as Record<string, string>)[step.keep] = (body as { id: string }).id;
  return answered;
}

const [CONSENT, SETTINGS] = ['POST /v1/me/consents', 'PATCH /v1/me/settings'];
const USERNAME = 'post /v1/me/profile/username';
const NAME = 'POST /v1/me/profile/username';
const CODE = 'POST /v1/me/rewards/code';
const SESSION = 'POST /v1/session';
const [RULE, INBOX] = ['/v1/me/alerts', 'PATCH /v1/me/inbox'];
const LINK = 'POST /v1/me/telegram/link-code';
const [STEP, WALLETS, LOGINS] = ['POST /v1/me/step-up', 'POST /v1/me/wallets', 'POST /v1/me/identities'];
/** The account the wallet steps are of. */
const byEmpty = (step: Step): Step => ({ as: 'empty', ...step });
const register = (privyWalletId: string, extra: object = {}) => ({
  ...{ family: 'evm', name: 'Trading', privyWalletId, origin: 'created' },
  ...extra,
});
const IMPORT = register('pw-import', { origin: 'imported', stepUpId: 'step-answered' });
const begun = (json: object = { action: 'export-key' }): Step => byEmpty({ to: STEP, json, status: 200 });
const removed = (address: string): Step => byEmpty({ to: `DELETE /v1/me/wallets/${address}`, status: 204 });
const signedIn = (user: string, more: object = {}): Step => ({
  ...{ as: null, to: SESSION, json: { privyToken: user, turnstileToken: 'passed', ...more }, status: 201 },
});
const refused = (user: string, code: string, more: object = {}): Step => ({
  ...{ ...signedIn(user, more), status: 403, code },
});
const wallet = (method: string, byte: string) => `${method} /v1/me/wallets/evm:0x${byte.repeat(20)}`;
const invalid = (to: string, bodies: readonly unknown[]): Step[] =>
  bodies.map((json) => ({ to, json, status: 400, code: 'invalid_input' }));
const settings = (revision: number, changes: unknown, status = 200, code?: string): Step => ({
  ...{ to: SETTINGS, json: { revision, changes }, status },
  ...(code && { code }),
});

const delivery = { channels: ['inbox'], cooldownSeconds: 60, quietHours: null, digest: 'off' };
const quiet = { from: '22:00', to: '06:30', timeZone: 'Asia/Jakarta' };
const login = { kind: 'new-login', subject: null, condition: {}, delivery };
const move = {
  kind: 'price-move',
  subject: { type: 'token', id: 'base:0x1' },
  condition: { thresholdPercent: '5', windowSeconds: 3600 },
  delivery: { ...delivery, channels: ['inbox', 'telegram'], quietHours: quiet, digest: 'daily' },
};
const create = (json: unknown, status = 201, code?: string): Step => ({
  ...{ to: `POST ${RULE}`, json, status },
  ...(code && { code }),
});

/** What is sent for each operation, in order: a later step meets what an earlier one wrote. */
const STEPS: Record<(typeof PORTED_WRITES)[number], readonly Step[]> = {
  acceptConsent: [
    { to: CONSENT, json: { kind: 'risk', version: '2026-01' }, status: 200, key: 'consent-one' },
    { to: CONSENT, json: { version: '2026-01', kind: 'risk' }, status: 200, key: 'consent-one' },
    {
      to: CONSENT,
      json: { kind: 'terms', version: '2026-01' },
      status: 422,
      key: 'consent-one',
      code: 'idempotency_key_reused',
    },
    { to: CONSENT, json: { kind: 'terms', version: '2026-01' }, status: 200 },
    { to: CONSENT, json: { kind: 'terms', version: '2025-01' }, status: 400, code: 'unknown_consent' },
    { as: 'empty', to: CONSENT, json: { kind: 'terms', version: '2026-01' }, status: 200, key: 'consent-one' },
    ...invalid(CONSENT, [{}, [], null, 'x', { kind: 'other', version: '1' }, { kind: 'terms', version: '' }]),
    ...invalid(CONSENT, [
      { kind: 'terms', version: 'x'.repeat(300) },
      { kind: 'terms', version: '1', more: 1 },
    ]),
  ],
  updateSettings: [
    settings(7, { slippagePercent: '2', swapSlippagePercent: 'auto' }),
    settings(7, { priority: 'fast' }, 409, 'stale_revision'),
    settings(8, { priority: 'fast', maxGasUsd: 'off', gasReserve: { base: '5', solana: '0' }, deadlineSeconds: 300 }),
    settings(9, { maxGasUsd: null, gasReserve: null, explorers: null, slippagePercent: null }),
    settings(10, {
      ...{
        explorers: { base: 'basescan' },
        alerts: { outOfRange: true, nearEdge: false, feesReady: true, transactions: true },
      },
      ...{ pairInversions: { 'a/b': false }, displayCurrency: 'IDR', exitAsset: 'native', abortOnTickDrift: false },
      ...{ confirmTransactions: true, autoWrapNative: false, zapAutoBalance: false },
    }),
    settings(11, { slippagePercent: '99999' }, 400, 'out_of_bounds'),
    settings(11, { maxGasUsd: '-1' }, 400, 'out_of_bounds'),
    settings(11, { slippagePercent: '99999', maxGasUsd: '99999999', priceImpactPercent: '1000' }, 400),
    settings(11, { maxSwapLossPercent: '1.0' }),
    { as: 'empty', ...settings(1, { priority: 'turbo' }, 409, 'stale_revision') },
    { as: 'empty', ...settings(0, { priority: 'turbo' }) },
    { as: 'empty', ...settings(1, { priority: null }) },
    { to: SETTINGS, raw: '{"revision":12.0,"changes":{"deadlineSeconds":6e1}}', status: 200 },
    ...invalid(SETTINGS, [
      {},
      { revision: 1 },
      { revision: 12, changes: {} },
      { revision: -1, changes: { priority: 'x' } },
    ]),
    ...invalid(
      SETTINGS,
      [
        ...[
          { gone: 1 },
          { deadlineSeconds: 45 },
          { deadlineSeconds: '60' },
          { slippagePercent: 1 },
          { slippagePercent: 'x' },
        ],
        ...[
          { gasReserve: { doge: '1' } },
          { gasReserve: { doge: '1', base: 'x' } },
          { gasReserve: { base: '01' } },
          { gasReserve: { base: '9'.repeat(79) } },
        ],
        ...[{ gasReserve: { base: `${2n ** 256n}` } }, { gasReserve: [] }, { explorers: { base: '' } }],
        ...[
          { displayCurrency: 'usd' },
          { alerts: { outOfRange: true } },
          { exitAsset: 'gold' },
          { autoWrapNative: 'yes' },
        ],
        ...[{ alerts: { outOfRange: true, nearEdge: true, feesReady: true, transactions: true, more: 1 } }],
        ...[{ pairInversions: { '': true } }, { pairInversions: { 'a/b': 1 } }, { maxGasUsd: '1e3' }],
        [],
      ].map((changes) => ({ revision: 13, changes })),
    ),
    { to: SETTINGS, raw: `{"revision":13,"changes":{"priority":"${'x'.repeat(MAX_BODY)}"}}`, status: 413 },
    { to: SETTINGS, raw: '{"revision":13,"changes":{"priority":', status: 400 },
    { to: SETTINGS, raw: '{"revision":13,"changes":{"priority":"fast"},"__proto__":{}}', status: 400 },
    { to: SETTINGS, raw: '', status: 400 },
    { to: SETTINGS, raw: 'x', status: 415, headers: { 'content-type': 'text/plain' } },
    { to: SETTINGS, raw: '{}', status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } },
  ],
  claimUsername: [
    { to: NAME, json: { username: 'lp_maxi' }, status: 200 },
    { to: NAME, json: { username: 'another' }, status: 409, code: 'change_cooldown' },
    { to: NAME, json: RUNNING, status: 409, key: 'still-running', code: 'idempotency_in_progress' },
    { to: NAME, json: { username: 'else' }, status: 422, key: 'still-running', code: 'idempotency_key_reused' },
    { to: NAME, json: { username: 'lp_maxi' }, status: 200, key: 'long-expired' },
    { as: 'empty', to: NAME, json: { username: 'parity_user' }, status: 409, code: 'reserved' },
    { as: 'empty', to: NAME, json: { username: 'parityboth' }, status: 409, code: 'reserved' },
    { as: 'empty', to: NAME, json: { username: 'taken_one' }, status: 409, key: 'let-go-again', code: 'taken' },
    { as: 'empty', to: NAME, json: { username: 'paritycode' }, status: 200, key: 'let-go-again' },
    { as: 'empty', to: NAME, json: { username: 'paritycode' }, status: 200, key: 'let-go-again' },
    { as: null, to: NAME, json: { username: 'nobody' }, status: 401 },
    { as: 'ended', to: NAME, json: { username: 'nobody' }, status: 401 },
    { as: 'unknown', to: NAME, json: { username: 'nobody' }, status: 401 },
    { as: null, to: NAME, json: {}, status: 401 },
    ...[null, 'short', 'x'.repeat(129), 'with space', 'é'.repeat(9)].map(
      (key): Step => ({ to: NAME, json: { username: 'lp_maxi' }, status: 400, key, code: 'idempotency_key_required' }),
    ),
    { to: NAME, json: { username: '!' }, status: 400, key: null, code: 'invalid_input' },
    ...['https://evil.test', 'null', ''].map(
      (origin): Step => ({
        to: NAME,
        json: { username: 'lp_maxi' },
        status: 403,
        code: 'cross_site',
        headers: { origin },
      }),
    ),
    ...(['cross-site', 'none', 'same-site', 'same-origin'] as const).map(
      (site): Step => ({
        ...{ to: NAME, json: { username: 'lp_maxi' }, headers: { 'sec-fetch-site': site } },
        status: site.startsWith('same') ? 200 : 403,
      }),
    ),
    ...invalid(NAME, [
      {},
      { username: 'ab' },
      { username: 'x'.repeat(21) },
      { username: 'LP_Maxi' },
      { username: 'a b c' },
      { username: 5 },
    ]),
    ...invalid(NAME, [{ username: 'abcé' }, { username: 'fine', other: 1 }]),
  ],
  claimReferralCode: [
    { to: CODE, json: { code: 'lpMAXI' }, status: 200 },
    { to: CODE, json: { code: 'takencode' }, status: 409, code: 'taken' },
    { to: CODE, json: { code: 'ParityCode' }, status: 409, code: 'reserved' },
    { to: CODE, json: { code: 'Fresh1' }, status: 200 },
    { to: CODE, json: { code: 'fresh1' }, status: 200 },
    { to: CODE, json: { code: 'Fresh2' }, status: 409, code: 'change_cooldown' },
    ...invalid(CODE, [{}, { code: 'ab' }, { code: 'a'.repeat(25) }, { code: 'a_bc' }, { code: null }]),
  ],
  startStepUp: [
    begun(),
    begun(),
    begun({ action: 'import-wallet', privyWalletId: 'pw-import' }),
    begun({ action: 'import-wallet', privyWalletId: 'pw-other' }),
    begun({ action: 'change-signer', operationId: 'operation-0009' }),
    { to: STEP, json: { action: 'send', operationId: 'operation-0009' }, status: 200 },
    ...['operation-0010', 'not-your-review', 'no-such-operation'].map(
      (operationId): Step => ({
        to: STEP,
        json: { action: 'send', operationId },
        status: 403,
        code: 'step_up_refused',
      }),
    ),
    ...invalid(STEP, [
      ...[{}, null, { action: 'other' }, { action: 'send' }, { action: 'send', operationId: 'x' }],
      ...[{ action: 'send', operationId: null }, { action: 'send', privyWalletId: 'pw' }, { action: 'import-wallet' }],
      ...[
        { action: 'export-key', privyWalletId: 'pw' },
        { action: 'export-key', more: 1 },
      ],
      ...[
        { action: 'send', more: 1 },
        { action: 'import-wallet', operationId: 'x' },
      ],
      ...['has space', 'a\nb', '', 'x'.repeat(129), '\ufeff', '\u00a0', '😀'.repeat(65), 5].map((privyWalletId) => ({
        action: 'import-wallet',
        privyWalletId,
      })),
    ]),
    byEmpty({ to: STEP, json: { action: 'import-wallet', privyWalletId: '\u0085😀' }, status: 200 }),
  ],
  createWallet: [
    byEmpty({ to: WALLETS, json: register('pw-evm'), status: 201, key: 'wallet-one' }),
    byEmpty({ to: WALLETS, json: register('pw-evm'), status: 201, key: 'wallet-one' }),
    byEmpty({ to: WALLETS, json: register('pw-evm', { name: 'Again' }), status: 201 }),
    byEmpty({ to: WALLETS, json: register('pw-solana', { family: 'solana', name: 'é'.repeat(40) }), status: 201 }),
    ...['pw-nobody', 'pw-not-an-address', 'pw-third-0'].map((id) =>
      byEmpty({ to: WALLETS, json: register(id), status: 403, code: 'wallet_not_owned' }),
    ),
    byEmpty({ to: WALLETS, json: register('pw-evm-2', { family: 'solana' }), status: 403, code: 'wallet_not_owned' }),
    byEmpty({ to: WALLETS, json: register('pw-import', { family: 'solana' }), status: 403, code: 'wallet_not_owned' }),
    byEmpty({ to: WALLETS, json: register('pw-held'), status: 409, code: 'wallet_taken' }),
    byEmpty({ to: WALLETS, json: register('privy-1'), status: 409, code: 'wallet_taken' }),
    // Only the vendor's word makes a wallet one that was created.
    byEmpty({ to: WALLETS, json: register('pw-import'), status: 403, code: 'step_up_required' }),
    byEmpty({ to: WALLETS, json: register('pw-said-imported'), status: 403, code: 'step_up_required' }),
    ...['step-too-old', 'step-of-export', 'step-of-another', 'step-of-full', 'step-expired', 'no-such-step'].map(
      (stepUpId) =>
        byEmpty({
          ...{ to: WALLETS, json: register('pw-import', { origin: 'imported', stepUpId }), status: 403 },
          code: 'step_up_required',
        }),
    ),
    // The proof of an import registers its own wallet, once.
    byEmpty({ to: WALLETS, json: IMPORT, status: 201 }),
    removed(`evm:${IMPORTED}`),
    byEmpty({ to: WALLETS, json: IMPORT, status: 403, code: 'step_up_required' }),
    { as: 'fourth', to: WALLETS, json: register('pw-evm'), status: 403, code: 'wallet_not_owned' },
    // One that comes back is the wallet it was, under its new name, and is announced again.
    removed(`evm:${EVM}`),
    byEmpty({ to: WALLETS, json: register('pw-evm', { name: 'Back' }), status: 201 }),
    ...[0, 1, 2, 3, 4, 5].map(
      (i): Step => ({
        ...{ as: 'third', to: WALLETS, json: register(`pw-third-${i}`), status: i < 5 ? 201 : 409 },
        ...(i === 5 && { code: 'wallet_limit' }),
      }),
    ),
    ...invalid(WALLETS, [
      ...[
        {},
        register(''),
        register('x'.repeat(129)),
        register('pw', { name: '' }),
        register('pw', { name: 'x'.repeat(41) }),
      ],
      ...[
        register('pw', { family: 'svm' }),
        register('pw', { origin: 'imported' }),
        register('pw', { origin: 'linked' }),
      ],
      ...[
        register('pw', { stepUpId: 'x' }),
        register('pw', { origin: 'imported', more: 1 }),
        register('pw', { more: 1 }),
      ],
    ]),
  ],
  syncIdentities: [
    { to: LOGINS, json: { privyToken: 'did:full' }, status: 200, key: 'logins-one' },
    { to: LOGINS, json: { privyToken: 'did:full' }, status: 200, key: 'logins-one' },
    { to: LOGINS, json: { privyToken: 'did:full' }, status: 200 },
    { to: LOGINS, json: { privyToken: 'did:empty' }, status: 403, code: 'token_not_account' },
    { to: LOGINS, json: { privyToken: 'bad' }, status: 401, code: 'invalid_token' },
    { to: LOGINS, json: { privyToken: 'no-keys' }, status: 503, code: 'identities_unavailable' },
    { as: 'fourth', to: LOGINS, json: { privyToken: 'did:fourth' }, status: 403, code: 'token_not_account' },
    { as: 'third', to: LOGINS, json: { privyToken: 'did:third' }, status: 503, code: 'identities_unavailable' },
    // Its second login is another account's, so neither is linked.
    byEmpty({ to: LOGINS, json: { privyToken: 'did:empty' }, status: 409, code: 'identity_taken' }),
    ...invalid(LOGINS, [{}, { privyToken: '' }, { privyToken: 5 }, { privyToken: 'x', more: 1 }]),
  ],
  renameWallet: [
    { to: wallet('PATCH', 'a1'), json: { name: 'Vault 😀' }, status: 200 },
    { to: wallet('PATCH', 'a1'), json: { name: '😀'.repeat(40) }, status: 200 },
    { to: wallet('PATCH', 'A4'), json: { name: 'Mixed case' }, status: 200 },
    { to: wallet('PATCH', 'a1'), json: { name: 'a\u0000b' }, status: 500, code: 'internal_error' },
    { to: 'PATCH /v1/me/wallets/evm:0xabc', json: { name: 'x' }, status: 404 },
    ...['a3', 'a6', 'a7', 'ff'].map(
      (byte): Step => ({ to: wallet('PATCH', byte), json: { name: 'Mine' }, status: 404 }),
    ),
    ...invalid(wallet('PATCH', 'a1'), [
      {},
      { name: '' },
      { name: 'x'.repeat(41) },
      { name: '😀'.repeat(41) },
      { name: 1 },
    ]),
    ...invalid('PATCH /v1/me/wallets/btc:abc', [{ name: 'x' }, { name: '' }]),
  ],
  removeWallet: [
    { to: wallet('DELETE', 'a5'), status: 409, code: 'wallet_busy' },
    { to: wallet('DELETE', 'a4'), status: 204, key: null },
    { to: wallet('DELETE', 'a4'), status: 404 },
    ...['a3', 'a6', 'a7'].map((byte): Step => ({ to: wallet('DELETE', byte), status: 404 })),
    { to: 'DELETE /v1/me/wallets/nothing', status: 400 },
    { to: wallet('DELETE', 'a1'), raw: 'x', status: 415, headers: { 'content-type': 'text/plain' } },
    { as: null, to: wallet('DELETE', 'a1'), status: 401 },
  ],
  // The status of operation `i` is `(i % 9)` of review, submitted, pending, …, expired, abandoned.
  abandonOperation: [
    { to: 'DELETE /v1/operations/operation-0009', status: 204 },
    { to: 'DELETE /v1/operations/operation-0009', status: 204 },
    { to: 'DELETE /v1/operations/operation-0007', status: 204 },
    { to: 'DELETE /v1/operations/operation-0008', status: 204 },
    ...[1, 2, 3, 4, 5, 6].map(
      (i): Step => ({ to: `DELETE /v1/operations/operation-000${i}`, status: 409, code: 'operation_signed' }),
    ),
    { to: 'DELETE /v1/operations/not-your-review', status: 404 },
    { to: 'DELETE /v1/operations/operation-9999', status: 404 },
    { to: 'DELETE /v1/operations/x', status: 400 },
  ],
  createAlertRule: [
    { ...create(login), keep: 'login' },
    { ...create(move), keep: 'move' },
    { ...create({ ...login, subject: { type: 'account', id: 'any' } }), keep: 'account' },
    create(login, 409, 'rule_limit'),
    { as: 'fourth', ...create(login, 409, 'rule_limit') },
    create({ ...login, condition: { thresholdPercent: '5' } }, 400, 'invalid_condition'),
    create({ ...move, condition: {} }, 400, 'invalid_condition'),
    create({ ...move, condition: { ...move.condition, levelUsd: '1' } }, 400, 'invalid_condition'),
    create({ ...move, subject: null }, 400, 'invalid_subject'),
    create({ ...move, subject: { type: 'position', id: 'x' } }, 400, 'invalid_subject'),
    create({ ...move, subject: { type: 'token', id: 'a\u00a0b' } }, 400, 'invalid_subject'),
    create({ ...login, subject: { type: 'token', id: 'x' } }, 400, 'invalid_subject'),
    ...invalid(`POST ${RULE}`, [
      ...[{}, { ...login, kind: 'nothing' }, { ...login, more: 1 }, { ...login, subject: { type: 'chain', id: 'x' } }],
      ...[
        { ...login, subject: { type: 'token', id: '' } },
        { ...login, condition: { more: 1 } },
        { ...login, condition: [] },
      ],
      ...[
        { ...move, condition: { thresholdPercent: 'x', windowSeconds: 7 } },
        { ...login, delivery: {} },
      ],
      ...[
        { ...delivery, channels: [] },
        { ...delivery, channels: ['fax'] },
        { ...delivery, cooldownSeconds: 86_401 },
      ].map((wrong) => ({ ...login, delivery: wrong })),
      ...[
        { ...quiet, from: '24:00' },
        { ...quiet, timeZone: '' },
        { ...quiet, more: 1 },
      ].map((quietHours) => ({
        ...login,
        delivery: { ...delivery, quietHours },
      })),
      { ...login, delivery: { ...delivery, channels: ['inbox', 'inbox', 'telegram'] } },
    ]),
  ],
  updateAlertRule: [
    { to: `PATCH ${RULE}/{move}`, json: { revision: 0, enabled: false }, status: 200 },
    { to: `PATCH ${RULE}/{move}`, json: { revision: 0, enabled: true }, status: 409, code: 'stale_revision' },
    { to: `PATCH ${RULE}/{move}`, json: { revision: 1, mutedUntil: 4_000_000_000 }, status: 200 },
    { to: `PATCH ${RULE}/{move}`, json: { revision: 2, mutedUntil: null, delivery }, status: 200 },
    { to: `PATCH ${RULE}/{move}`, json: { revision: 3 }, status: 200 },
    {
      to: `PATCH ${RULE}/{move}`,
      json: { revision: 4, condition: { windowSeconds: 300, thresholdPercent: '1' } },
      status: 200,
    },
    { to: `PATCH ${RULE}/{move}`, json: { revision: 5, condition: {} }, status: 400, code: 'invalid_condition' },
    { to: `PATCH ${RULE}/not-your-rule`, json: { revision: 1 }, status: 404 },
    { to: `PATCH ${RULE}/rule-0009`, json: { revision: 9 }, status: 404 },
    ...invalid(`PATCH ${RULE}/rule-0001`, [
      {},
      { revision: 1.5 },
      { revision: 1, enabled: 1 },
      { revision: 1, mutedUntil: -1 },
    ]),
    ...invalid(`PATCH ${RULE}/rule-0001`, [
      { revision: 2 ** 53 },
      { revision: 1, kind: 'x' },
      { revision: 1, delivery: null },
    ]),
    ...invalid(`PATCH ${RULE}/x`, [{ revision: 1 }, {}]),
  ],
  deleteAlertRule: [
    { to: `DELETE ${RULE}/{login}`, status: 204 },
    { to: `DELETE ${RULE}/{login}`, status: 404 },
    { to: `DELETE ${RULE}/not-your-rule`, status: 404 },
    { to: `DELETE ${RULE}/x`, status: 400 },
    { to: `DELETE ${RULE}/rule-0002`, raw: '', status: 400, code: 'invalid_request' },
    { to: `DELETE ${RULE}/rule-0002`, raw: '{"any":1}', status: 204 },
  ],
  markInboxRead: [
    {
      to: INBOX,
      json: { ids: ['notice-0001', 'notice-0001', 'notice-0004', 'someone-else', 'gone-altogether'] },
      status: 200,
    },
    { to: INBOX, json: { all: true }, status: 200 },
    { to: INBOX, json: { all: true }, status: 200 },
    { as: 'empty', to: INBOX, json: { all: true }, status: 200 },
    ...invalid(INBOX, [
      {},
      { all: false },
      { ids: [] },
      { ids: ['x'] },
      { ids: ['notice-0001'], all: true },
      [],
      { ids: 'x' },
      { ids: ['notice-0001'], more: 1 },
    ]),
    ...invalid(INBOX, [{ ids: Array.from({ length: 101 }, () => 'notice-0001') }]),
  ],
  createTelegramLinkCode: [
    { to: LINK, status: 201 },
    { to: LINK, status: 201, key: 'link-code-one' },
    { as: 'third', to: LINK, status: 409, code: 'telegram_linked' },
    { to: LINK, status: 400, key: null },
  ],
  revokeSession: [
    { to: 'DELETE /v1/me/sessions/session-more-1', status: 204 },
    { to: 'DELETE /v1/me/sessions/session-more-1', status: 404 },
    { to: 'DELETE /v1/me/sessions/session-empty', status: 404 },
    { to: 'DELETE /v1/me/sessions/x', status: 400 },
    { as: 'c', to: 'DELETE /v1/me/sessions/session-third', status: 204 },
    { as: 'c', to: 'DELETE /v1/me/sessions/session-other', status: 401 },
  ],
  endOtherSessions: [
    { to: 'DELETE /v1/me/sessions', status: 204 },
    { to: 'DELETE /v1/me/sessions', status: 204 },
    { as: 'b', to: 'DELETE /v1/me/sessions', status: 401 },
    { as: 'empty', to: 'DELETE /v1/me/sessions', status: 204 },
  ],
  deleteSession: [
    { to: 'DELETE /v1/session', status: 403, headers: { 'sec-fetch-site': 'cross-site' }, code: 'cross_site' },
    { to: 'DELETE /v1/session', status: 204 },
    { to: 'DELETE /v1/session', status: 401 },
    { as: null, to: 'DELETE /v1/session', status: 401 },
  ],
  createSession: [
    signedIn('did:full'),
    { ...signedIn('did:full'), headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' } },
    { ...signedIn('did:full'), as: 'unknown' },
    signedIn('did:third'),
    signedIn('did:lifted'),
    // A refusal leaves the session the request came with, and a success ends it, whosever it is.
    { ...refused('did:closed', 'account_unavailable'), as: 'fourth' },
    { ...refused('did:stranger', 'invite_required'), as: 'fourth' },
    { ...signedIn('did:full'), as: 'fourth' },
    { ...signedIn('did:full'), as: 'fourth', status: 401, code: 'session_ended' },
    { ...signedIn('did:full'), as: 'ended', status: 401, code: 'session_ended' },
    ...['suspended', 'sanctioned', 'banned', 'banned-evm', 'banned-solana', 'watcher'].map((who) =>
      refused(`did:${who}`, 'account_unavailable'),
    ),
    ...['WRONG', 'good', 'LATE', 'GONE'].map((inviteCode) => refused('did:guest', 'invite_required', { inviteCode })),
    refused('did:banned', 'account_unavailable', { inviteCode: 'GOOD' }),
    signedIn('did:guest', { inviteCode: 'GOOD' }),
    signedIn('did:guest'),
    refused('did:late-guest', 'invite_required', { inviteCode: 'GOOD' }),
    refused('did:full', 'challenge_failed', { turnstileToken: 'robot' }),
    { ...signedIn('did:full', { turnstileToken: 'unchecked' }), status: 503, code: 'sign_in_unavailable' },
    { ...signedIn('no-keys'), status: 503, code: 'sign_in_unavailable' },
    { ...signedIn('bad'), status: 401, code: 'invalid_token' },
    { ...signedIn('did:full'), status: 401, code: 'unauthenticated', headers: { authorization: 'Bearer x' } },
    { ...signedIn('did:full'), status: 400, code: 'idempotency_key_required', key: null },
    { ...signedIn('did:full'), status: 403, code: 'cross_site', headers: { origin: 'https://evil.test' } },
    ...invalid(SESSION, [
      ...[{}, null, { privyToken: 'x' }, { privyToken: '', turnstileToken: 'x' }],
      ...[{ more: 1 }, { inviteCode: '' }, { inviteCode: 'x'.repeat(65) }, { turnstileToken: 'x'.repeat(2049) }].map(
        (wrong) => ({ privyToken: 'did:full', turnstileToken: 'passed', ...wrong }),
      ),
    ]).map((step): Step => ({ ...step, as: null })),
  ],
};

describe.each(Object.entries(STEPS))('%s', (_operation, steps) => {
  it('answers and stores what TypeScript does', async () => {
    for (const step of steps) await send(step);
    const [typescript, stored] = await Promise.all([tables(owners[0]), tables(owners[1])]);
    expect([onlyIn(stored, typescript), onlyIn(typescript, stored)]).toEqual([{}, {}]);
  });
});

/**
 * TypeScript claims a key, writes and keeps the answer in three transactions: a crash between them leaves a key that is
 * taken over a minute later and runs the write again. Rust does all three in one, so a copy that arrives meanwhile waits
 * for the first and is given its answer.
 */
it('runs a write once when its copies arrive together', async () => {
  const ask = {
    method: 'POST',
    headers: {
      ...{ origin: webOrigin, 'content-type': 'application/json', 'idempotency-key': 'all-at-once' },
      ...cookie('third'),
    },
    body: JSON.stringify(login),
  } as const;
  const answers = await Promise.all(Array.from({ length: 4 }, () => askRust(rust.port, RULE, ask)));
  expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
  expect(new Set(answers.map(({ body }) => (body as { id: string }).id)).size).toBe(1);
  expect(answers.filter(({ headers }) => headers['idempotent-replayed'] === 'true')).toHaveLength(3);
  const { rows } = await owners[1].query('SELECT 1 FROM alert.rules WHERE principal_id = $1', [THIRD]);
  expect(rows).toHaveLength(1);
});
