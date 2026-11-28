import { createDecipheriv } from 'node:crypto';
import { telegramLinkCodeSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { telegramKeysOf } from '../../src/auth/telegram-keys.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let pub: FastifyInstance;
let internal: FastifyInstance;
let bare: FastifyInstance;

const SUBJECT_KEY = 'a'.repeat(64);
const CHAT_KEY = 'b'.repeat(64);
const keys = telegramKeysOf({ TELEGRAM_SUBJECT_KEY: SUBJECT_KEY, TELEGRAM_CHAT_KEY: CHAT_KEY });

const options = (kind: 'public' | 'internal', extra: object) => ({
  ...serverBase,
  settings: () => ({
    ...defaultSettings,
    'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
  }),
  kind,
  services: { pool: reader, redis, ping: async () => true } as unknown as Services,
  log: silentLog,
  lifecycle: { draining: false },
  ...extra,
});

let n = 0;
const makeCode = (session: Opened) =>
  pub.inject({
    method: 'POST',
    url: '/v1/me/telegram/link-code',
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      'idempotency-key': `tg-code-${++n}`,
    },
  });
const redeem = (body: object, server = internal, token = serverBase.serviceToken) =>
  server.inject({
    method: 'POST',
    url: '/v1/telegram/link',
    payload: body,
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': `tg-link-${++n}` },
  });
const codeOf = async (session: Opened) => telegramLinkCodeSchema.parse((await makeCode(session)).json()).code;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  pub = await buildServer(options('public', {}));
  internal = await buildServer(options('internal', { telegramKeys: keys }));
  bare = await buildServer(options('internal', {}));
});

afterAll(async () => {
  await Promise.all([pub.close(), internal.close(), bare.close()]);
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('linking a Telegram chat', () => {
  it('links the chat of a live code once, stores only an HMAC and a sealed chat id, and audits it', async () => {
    const a = await openSession(reader, redis, 'did:privy:tg-a');
    const code = await codeOf(a);
    const res = await redeem({ code, telegramUser: '1001', chatId: '-1001' });
    expect(res.statusCode).toBe(204);
    const row = (
      await owner.query<{ subject: string; chat_id_encrypted: Buffer }>(
        "SELECT subject, chat_id_encrypted FROM users.identities WHERE principal_id = $1 AND provider = 'telegram'",
        [a.principal],
      )
    ).rows[0];
    expect(row?.subject).toBe(keys?.subjectOf('1001'));
    expect(row?.subject).not.toContain('1001');
    const sealed = row?.chat_id_encrypted ?? Buffer.alloc(0);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(CHAT_KEY, 'hex'), sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(row?.subject ?? ''));
    decipher.setAuthTag(sealed.subarray(-16));
    expect(Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]).toString()).toBe('-1001');
    const audited = await owner.query(
      "SELECT 1 FROM audit.log WHERE action = 'identity_link' AND subject = 'telegram'",
    );
    expect(audited.rowCount).toBeGreaterThanOrEqual(1);
    // The code is spent: the same code is now unknown.
    expect((await redeem({ code, telegramUser: '1001', chatId: '-1001' })).statusCode).toBe(404);
  });

  it('refuses a wrong code and an expired one with the same 404, and a new code ends the one before', async () => {
    const b = await openSession(reader, redis, 'did:privy:tg-b');
    const first = await codeOf(b);
    const second = await codeOf(b);
    expect((await redeem({ code: first, telegramUser: '1002', chatId: '1002' })).statusCode).toBe(404);
    await owner.query(
      "UPDATE users.telegram_link_codes SET expires_at = now() - interval '1 second' WHERE principal_id = $1",
      [b.principal],
    );
    expect((await redeem({ code: second, telegramUser: '1002', chatId: '1002' })).statusCode).toBe(404);
    expect((await redeem({ code: 'ZZZZZZZZ', telegramUser: '1002', chatId: '1002' })).statusCode).toBe(404);
  });

  it('keeps the code when the Telegram user is linked to another account, and refuses a second code for a linked account', async () => {
    const c = await openSession(reader, redis, 'did:privy:tg-c');
    const d = await openSession(reader, redis, 'did:privy:tg-d');
    expect((await redeem({ code: await codeOf(c), telegramUser: '1003', chatId: '1003' })).statusCode).toBe(204);
    const dCode = await codeOf(d);
    expect((await redeem({ code: dCode, telegramUser: '1003', chatId: '1003' })).statusCode).toBe(409);
    expect(
      (await owner.query('SELECT 1 FROM users.telegram_link_codes WHERE principal_id = $1', [d.principal])).rowCount,
    ).toBe(1);
    expect((await makeCode(c)).statusCode).toBe(409);
  });

  it('answers only the service credential on the internal listener, and 503 without the keys', async () => {
    const e = await openSession(reader, redis, 'did:privy:tg-e');
    const code = await codeOf(e);
    expect((await redeem({ code, telegramUser: '1004', chatId: '1004' }, internal, 'y'.repeat(32))).statusCode).toBe(
      401,
    );
    expect((await redeem({ code, telegramUser: '1004', chatId: '1004' }, bare)).statusCode).toBe(503);
    expect(
      (await owner.query('SELECT 1 FROM users.telegram_link_codes WHERE principal_id = $1', [e.principal])).rowCount,
    ).toBe(1);
  });

  it('needs a session to ask for a code', async () => {
    const res = await pub.inject({
      method: 'POST',
      url: '/v1/me/telegram/link-code',
      headers: { origin: webOrigin, 'idempotency-key': 'tg-anon-key' },
    });
    expect(res.statusCode).toBe(401);
  });
});
