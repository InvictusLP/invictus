import { deliveryPageSchema, telegramStatusSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { telegramKeysOf } from '../../src/auth/telegram-keys.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';
import { openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let internal: FastifyInstance;
let bare: FastifyInstance;

const keys = telegramKeysOf({ TELEGRAM_SUBJECT_KEY: 'a'.repeat(64), TELEGRAM_CHAT_KEY: 'b'.repeat(64) });
const auth = { authorization: `Bearer ${serverBase.serviceToken}` };

const options = (extra: object) => ({
  ...serverBase,
  settings: () => defaultSettings,
  kind: 'internal' as const,
  services: { pool: reader, redis, ping: async () => true } as unknown as Services,
  log: silentLog,
  lifecycle: { draining: false },
  ...extra,
});

const link = async (did: string, user: string) => {
  const session = await openSession(reader, redis, did);
  const subject = keys?.subjectOf(user) ?? '';
  await owner.query(
    "INSERT INTO users.identities (principal_id, provider, subject, chat_id_encrypted) VALUES ($1, 'telegram', $2, $3)",
    [session.principal, subject, keys?.sealChat(user, subject)],
  );
  return session.principal;
};
let n = 0;
const deliver = async (principal: string, message: object, channel = 'telegram') => {
  const { rows } = await owner.query<{ id: string }>(
    "INSERT INTO alert.notifications (principal_id, kind, title) VALUES ($1, 'info', $2) RETURNING id",
    [principal, `t${++n}`],
  );
  return (
    await owner.query<{ id: string }>(
      "INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, message) VALUES ($1, $2, $3, 'pending', $4) RETURNING id",
      [principal, rows[0]?.id, channel, JSON.stringify(message)],
    )
  ).rows[0]?.id as string;
};
const list = (query = '') => internal.inject({ method: 'GET', url: `/v1/telegram/deliveries${query}`, headers: auth });
const ack = (id: string) =>
  internal.inject({
    method: 'POST',
    url: `/v1/telegram/deliveries/${id}/ack`,
    headers: { ...auth, 'idempotency-key': `ack-key-${++n}` },
  });

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  internal = await buildServer(options({ telegramKeys: keys }));
  bare = await buildServer(options({}));
});

afterAll(async () => {
  await Promise.all([internal.close(), bare.close()]);
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('the Telegram delivery queue', () => {
  it('lists each pending message for its own chat, pages after a cursor and drops an acknowledged one once', async () => {
    const a = await link('did:privy:dq-a', '2001');
    const b = await link('did:privy:dq-b', '2002');
    const first = await deliver(a, { kind: 'alert', text: 'for a', href: '/alerts' });
    const second = await deliver(b, { kind: 'operation', text: 'for b', href: null });
    await deliver(a, { kind: 'alert', text: 'unreadable', href: 'https://evil.example' });
    const page = deliveryPageSchema.parse((await list('?limit=1')).json());
    expect(page.items).toMatchObject([{ id: first, telegramUser: '2001', text: 'for a', href: '/alerts' }]);
    expect(page.nextCursor).toBe(first);
    const next = deliveryPageSchema.parse((await list(`?cursor=${first}`)).json());
    expect(next.items.map((item) => [item.id, item.telegramUser])).toEqual([[second, '2002']]);
    expect(next.nextCursor).toBeNull();
    expect((await ack(first)).statusCode).toBe(204);
    expect((await ack(first)).statusCode).toBe(204);
    expect(deliveryPageSchema.parse((await list()).json()).items.map((item) => item.id)).toEqual([second]);
    const row = await owner.query('SELECT status, attempts FROM alert.deliveries WHERE id = $1', [first]);
    expect(row.rows).toEqual([{ status: 'acked', attempts: 1 }]);
  });

  it('refuses a bad cursor, an unknown id, a wrong credential, and serves nothing without the keys', async () => {
    expect((await list('?cursor=nope')).statusCode).toBe(400);
    expect((await ack('not-a-uuid')).statusCode).toBe(404);
    expect(
      (
        await internal.inject({
          method: 'GET',
          url: '/v1/telegram/deliveries',
          headers: { authorization: `Bearer ${'y'.repeat(32)}` },
        })
      ).statusCode,
    ).toBe(401);
    expect((await bare.inject({ method: 'GET', url: '/v1/telegram/deliveries', headers: auth })).statusCode).toBe(503);
  });
});

describe('the Telegram status command', () => {
  const status = (telegramUser: string, server = internal) =>
    server.inject({ method: 'GET', url: `/v1/telegram/status?telegramUser=${telegramUser}`, headers: auth });

  it("counts only the asking user's own account, never another's", async () => {
    const a = await link('did:privy:st-a', '3001');
    const b = await link('did:privy:st-b', '3002');
    await owner.query(
      "INSERT INTO alert.notifications (principal_id, kind, title) VALUES ($1, 'info', 'x'), ($1, 'info', 'y'), ($2, 'info', 'z')",
      [a, b],
    );
    await owner.query("UPDATE alert.notifications SET read_at = now() WHERE principal_id = $1 AND title = 'y'", [a]);
    await owner.query(
      "INSERT INTO alert.rules (principal_id, kind, condition, delivery, schema_version) VALUES ($1, 'out-of-range', '{}', '{}', 1)",
      [b],
    );
    expect(telegramStatusSchema.parse((await status('3001')).json())).toEqual({ unreadAlerts: 1, activeRules: 0 });
    expect(telegramStatusSchema.parse((await status('3002')).json())).toEqual({ unreadAlerts: 1, activeRules: 1 });
  });

  it('answers the same 404 for an unlinked user, and refuses without keys or credential', async () => {
    expect((await status('3999')).statusCode).toBe(404);
    expect((await status('3999', bare)).statusCode).toBe(503);
    const anon = await internal.inject({ method: 'GET', url: '/v1/telegram/status?telegramUser=3001' });
    expect(anon.statusCode).toBe(401);
    expect((await status('abc')).statusCode).toBe(400);
  });
});
