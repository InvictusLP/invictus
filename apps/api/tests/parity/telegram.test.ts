import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { deliveryPageSchema } from '@invictus/schemas';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { telegramKeysOf } from '../../src/auth/telegram-keys.ts';
import { EMPTY, FULL, seed } from './seed.ts';
import { type Ask, agreed, askRust, askTypeScript, startRust, startTypeScript } from './servers.ts';

const auth = { authorization: 'Bearer ' + 'x'.repeat(32) };
const base = '/v1/telegram/';
const id = '0190a0b0-0000-7000-8000-000000000921';
const code = 'ABCDEFGH';
const keys = telegramKeysOf({ TELEGRAM_SUBJECT_KEY: '11'.repeat(32), TELEGRAM_CHAT_KEY: '22'.repeat(32) });
let app: FastifyInstance;
let rust: Awaited<ReturnType<typeof startRust>>;
let redis: Redis;
let db: pg.Pool;
const databases: TestDatabase[] = [];
beforeAll(async () => {
  const url = inject('databaseUrl');
  const first = await createTestDatabase(url);
  databases.push(first);
  const owner = first.pool({ max: 1 });
  await seed(owner);
  // Make this the account's enabled Telegram price rule. The worker stores the fired
  // notification and its delivery together, which is the start of this flow.
  await owner.query(
    "UPDATE alert.rules SET delivery=(SELECT delivery FROM alert.rules WHERE public_id='rule-0002'),last_fired_at=now() WHERE public_id='rule-0001'",
  );
  await owner.query(
    "INSERT INTO users.telegram_link_codes(principal_id,code_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes'),($3,$4,now()+interval '10 minutes')",
    [FULL, createHash('sha256').update(code).digest(), EMPTY, createHash('sha256').update('23456789').digest()],
  );
  await owner.query(
    `WITH notice AS (
 INSERT INTO alert.notifications(principal_id,public_id,kind,title,rule_id,href)
 SELECT principal_id,'notice-fired',kind,'Price moved',id,'/positions' FROM alert.rules WHERE public_id='rule-0001' RETURNING id,principal_id)
 INSERT INTO alert.deliveries(id,principal_id,notification_id,channel,status,message)
 SELECT $1,principal_id,id,'telegram','pending','{"text":"Price moved","href":"/positions","kind":"alert"}' FROM notice`,
    [id],
  );
  await owner.end();
  const second = await createTestDatabase(url, new URL(first.url).pathname.slice(1));
  databases.push(second);
  db = second.pool({ max: 1 });
  redis = new Redis(inject('redisUrl'), { db: 2 });
  app = await startTypeScript(first.pool({ max: 4, options: '-c role=api' }), redis, undefined, 'internal');
  rust = await startRust(second.url, undefined, 'internal');
});
afterAll(async () => {
  await rust?.stop();
  await app?.close();
  redis?.disconnect();
  await Promise.all(databases.map((d) => d.drop()));
});

const write = (body?: unknown, key = 'telegram-update-123'): Ask => ({
  method: 'POST',
  headers: { ...auth, 'idempotency-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: JSON.stringify(body),
});
async function same(path: string, status: number, ask: Ask = { headers: auth }) {
  const ts = await askTypeScript(app, base + path, ask);
  const rs = await askRust(rust.port, base + path, ask);
  expect(ts.status, path).toBe(status);
  if (path === 'deliveries' && status === 200) {
    const page = deliveryPageSchema.parse(rs.body);
    if (page.items.length)
      expect(page.items[0]).toMatchObject({
        notificationId: 'notice-fired',
        alertKind: 'price-move',
        digest: false,
        ruleId: 'rule-0001',
      });
    rs.body = {
      ...page,
      items: page.items.map(({ notificationId: _n, alertKind: _k, digest: _d, ruleId: _r, ...old }) => old),
    };
  }
  expect(agreed(rs), path).toEqual(agreed(ts));
}
function as(user: string, path: string, ask: Ask = {}) {
  return askRust(rust.port, base + path, { ...ask, headers: { ...auth, ...ask.headers, 'x-telegram-user': user } });
}
describe('Telegram internal listener', () => {
  it('matches TypeScript without the service credential, without a link and on invalid cursors', async () => {
    await same('deliveries', 401, {});
    await same('status?telegramUser=7', 401, { headers: { authorization: 'Bearer wrong' } });
    await same('status?telegramUser=7', 404);
    await same('deliveries?cursor=bad', 400);
    await same('link', 404, write({ code: '00000000', telegramUser: '7', chatId: '7' }));
  });
  it('links once, seals for the same subject as TypeScript, and scopes status to the chat', async () => {
    const link = write({ code, telegramUser: '7', chatId: '7' });
    await same('link', 204, link);
    await same('link', 404, link);
    await same('link', 409, write({ code: '23456789', telegramUser: '7', chatId: '7' }));
    await same('link', 204, write({ code: '23456789', telegramUser: '8', chatId: '8' }));
    for (const database of databases) {
      const rows = await database
        .pool({ max: 1 })
        .query('SELECT chat_id_encrypted FROM users.identities WHERE subject=$1', [keys?.subjectOf('7')]);
      expect(keys?.openChat(rows.rows[0].chat_id_encrypted, keys.subjectOf('7'))).toBe('7');
    }
    await same('status?telegramUser=7', 200);
    await same('status?telegramUser=8', 200);
  });
  it('projects a fired alert and acknowledges once across redelivery', async () => {
    await same('deliveries', 200);
    await same('deliveries', 200);
    await same('deliveries/' + id + '/ack', 204, write());
    await same('deliveries/' + id + '/ack', 204, write());
    await same('deliveries', 200);
    expect((await db.query('SELECT status FROM alert.deliveries WHERE id=$1', [id])).rows).toEqual([
      { status: 'acked' },
    ]);
  });
  it('refuses missing keys and ignores cookies on the service listener', async () => {
    const database = databases[0];
    if (!database) throw new Error('missing database');
    const alt = await startRust(database.url, undefined, 'unconfigured');
    const ts = await startTypeScript(
      database.pool({ max: 1, options: '-c role=api' }),
      redis,
      undefined,
      'unconfigured',
    );
    try {
      for (const path of ['status?telegramUser=7', 'deliveries']) {
        const actual = await askRust(alt.port, base + path, { headers: auth });
        expect(actual.status).toBe(503);
        expect(agreed(actual)).toEqual(agreed(await askTypeScript(ts, base + path, { headers: auth })));
      }
    } finally {
      await alt.stop();
      await ts.close();
    }
    expect(
      (await askRust(rust.port, base + 'wallets', { headers: { cookie: '__Host-invictus_session=full' } })).status,
    ).toBe(401);
    expect((await askRust(rust.port, base + 'wallets', { headers: auth })).status).toBe(404);
    expect((await askRust(rust.port, '/v1/me/wallets', { headers: auth })).status).toBe(404);
  });
  it('uses only the linked account for every read, including individual positions and rules', async () => {
    for (const path of ['positions', 'inbox', 'rules', 'wallets', 'sessions', 'result']) {
      expect(
        (await askTypeScript(app, base + path, { headers: { ...auth, 'x-telegram-user': '7' } })).status,
        path,
      ).toBe(501);
      expect((await as('9', path)).status, path).toBe(404);
      expect((await as('7', path)).status, path).toBe(200);
      const other = await as('8', path);
      expect(other.status, path).toBe(200);
      expect(JSON.stringify(other.body)).not.toMatch(/notice-|rule-|not-your-rule/);
    }
    const page = (await as('7', 'positions?limit=1')).body as { positions: { id: string }[] };
    const first = page.positions[0];
    if (!first) throw new Error('no seeded position');
    const path = 'positions/' + encodeURIComponent(first.id);
    expect((await as('7', path)).body).toMatchObject({ id: first.id });
    expect((await as('8', path)).status).toBe(404);
    expect((await as('8', 'rules/rule-0001')).status).toBe(404);
    expect((await as('7', 'rules/not-your-rule')).status).toBe(404);
  });
  it('refuses cross-account writes and stale changes, and replays one revision once', async () => {
    expect(
      (
        await as('7', 'rules/rule-0002', {
          ...write({ revision: 2, condition: {} }, 'telegram-update-120'),
          method: 'PATCH',
        })
      ).status,
    ).toBe(400);
    const change = { ...write({ revision: 2, enabled: false }), method: 'PATCH' } as const;
    const path = 'rules/rule-0002';
    expect((await as('8', path, change)).status).toBe(404);
    expect((await as('7', path, change)).body).toMatchObject({ enabled: false, revision: 3 });
    expect((await as('7', path, change)).headers['idempotent-replayed']).toBe('true');
    expect((await as('7', 'rules/rule-0003', change)).status).toBe(422);
    expect(
      (await as('7', path, { ...write({ revision: 2, enabled: true }, 'telegram-update-124'), method: 'PATCH' }))
        .status,
    ).toBe(409);
    expect(
      (await as('8', 'inbox', { ...write({ ids: ['notice-fired'] }, 'telegram-update-125'), method: 'PATCH' })).body,
    ).toEqual({ unread: 0 });
    expect((await db.query("SELECT read_at FROM alert.notifications WHERE public_id='notice-fired'")).rows).toEqual([
      { read_at: null },
    ]);
  });
  // Opt in with the test executable reported by cargo test --no-run --bin invictus-telegram.
  it.runIf(process.env.PARITY_TELEGRAM_TEST_BIN)('delivers a fired alert and mutes its rule from the bot', async () => {
    const binary = process.env.PARITY_TELEGRAM_TEST_BIN;
    if (!binary) throw new Error('missing Telegram test executable');
    await db.query("UPDATE alert.deliveries SET status='pending',acked_at=NULL WHERE id=$1", [id]);
    const fake = fileURLToPath(new URL('../../../telegram/rust/tests/fakes/linked.mjs', import.meta.url));
    await promisify(execFile)(process.execPath, [fake, binary, String(rust.port)], { timeout: 25000 });
    const result = await db.query(
      "SELECT revision::int,muted_until BETWEEN now()+interval '479 minutes' AND now()+interval '481 minutes' AS muted FROM alert.rules WHERE public_id='rule-0001'",
    );
    expect(result.rows).toEqual([{ revision: 2, muted: true }]);
    expect((await db.query('SELECT status FROM alert.deliveries WHERE id=$1', [id])).rows).toEqual([
      { status: 'acked' },
    ]);
  });
  it('stops delivery without unlinking, then unlinks just the asking user', async () => {
    expect((await as('8', 'unreachable', write(undefined, 'telegram-update-130'))).status).toBe(204);
    expect((await as('8', 'inbox')).status).toBe(200);
    const unreachable = await db.query(
      'SELECT chat_id_encrypted IS NULL AS stopped FROM users.identities WHERE subject=$1',
      [keys?.subjectOf('8')],
    );
    expect(unreachable.rows).toEqual([{ stopped: true }]);
    expect((await as('8', 'unlink', write(undefined, 'telegram-update-131'))).status).toBe(204);
    expect((await as('8', 'inbox')).status).toBe(404);
    expect((await as('7', 'inbox')).status).toBe(200);
  });
});
