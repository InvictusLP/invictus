import { deliveryPageSchema } from '@invictus/contracts';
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
const options = (extra: object) => ({
  ...serverBase,
  settings: () => defaultSettings,
  kind: 'internal' as const,
  services: { pool: reader, redis, ping: async () => true } as unknown as Services,
  log: silentLog,
  lifecycle: { draining: false },
  ...extra,
});
const auth = { authorization: `Bearer ${serverBase.serviceToken}` };
const list = (query = '', server = internal) =>
  server.inject({ method: 'GET', url: `/v1/telegram/deliveries${query}`, headers: auth });
const ack = (id: string, server = internal) =>
  server.inject({
    method: 'POST',
    url: `/v1/telegram/deliveries/${id}/ack`,
    headers: { ...auth, 'idempotency-key': `ack-${id}-${Math.random()}` },
  });

/** A linked account with a chat and `count` pending deliveries; returns the delivery ids, oldest first. */
async function linked(
  did: string,
  chat: string,
  count: number,
  message: object = { kind: 'alert', text: 'Hello', href: '/positions' },
) {
  const session = await openSession(reader, redis, did);
  const subject = keys?.subjectOf(`user-${chat}`) ?? '';
  await owner.query(
    `INSERT INTO users.identities (principal_id, provider, subject, chat_id_encrypted) VALUES ($1, 'telegram', $2, $3)`,
    [session.principal, subject, keys?.sealChat(chat, subject)],
  );
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const note = await owner.query<{ id: string }>(
      `INSERT INTO alert.notifications (principal_id, kind, title, href) VALUES ($1, 'info', 'Hello', '/alerts') RETURNING id`,
      [session.principal],
    );
    const made = await owner.query<{ id: string }>(
      `INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, message)
       VALUES ($1, $2, 'telegram', 'pending', $3) RETURNING id`,
      [session.principal, note.rows[0]?.id, JSON.stringify(message)],
    );
    ids.push(made.rows[0]?.id ?? '');
  }
  return ids;
}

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

describe('Telegram deliveries', () => {
  it('lists pending deliveries oldest first with the chat they go to, and keeps listing them until acknowledged', async () => {
    const ids = await linked('did:privy:tg-a', '4001', 3);
    const page = deliveryPageSchema.parse((await list()).json());
    expect(page.items.map((item) => item.id)).toEqual(ids);
    expect(page.items[0]).toMatchObject({ telegramUser: '4001', kind: 'alert', text: 'Hello', href: '/positions' });
    expect(deliveryPageSchema.parse((await list()).json()).items).toHaveLength(3);
  });

  it('pages by the id of the last delivery', async () => {
    const first = deliveryPageSchema.parse((await list('?limit=2')).json());
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBe(first.items[1]?.id);
    const rest = deliveryPageSchema.parse((await list(`?limit=2&cursor=${first.nextCursor}`)).json());
    expect(rest.items.every((item) => item.id > (first.nextCursor ?? ''))).toBe(true);
    expect((await list('?cursor=nope')).statusCode).toBe(400);
  });

  it('acknowledges once, twice is once, an unknown id is 404, and an acknowledged delivery is no longer listed', async () => {
    const before = deliveryPageSchema.parse((await list()).json()).items;
    const target = before[0]?.id ?? '';
    expect((await ack(target)).statusCode).toBe(204);
    expect((await ack(target)).statusCode).toBe(204);
    const row = await owner.query('SELECT status, attempts FROM alert.deliveries WHERE id = $1', [target]);
    expect(row.rows).toEqual([{ status: 'acked', attempts: 1 }]);
    expect(deliveryPageSchema.parse((await list()).json()).items.map((item) => item.id)).not.toContain(target);
    expect((await ack('01900000-0000-7000-8000-0000000000ff')).statusCode).toBe(404);
    expect((await ack('not-a-uuid-at-all')).statusCode).toBe(404);
  });

  it('leaves out a delivery whose message is not a message and keeps the rest flowing', async () => {
    await linked('did:privy:tg-b', '4002', 1, { kind: 'bogus' });
    const ids = await linked('did:privy:tg-c', '4003', 1);
    const page = deliveryPageSchema.parse((await list('?limit=50')).json());
    expect(page.items.map((item) => item.id)).toContain(ids[0]);
    expect(page.items.every((item) => item.kind === 'alert')).toBe(true);
  });

  it('is 401 without the service credential, and 503 without the chat key', async () => {
    expect((await internal.inject({ method: 'GET', url: '/v1/telegram/deliveries' })).statusCode).toBe(401);
    expect((await list('', bare)).statusCode).toBe(503);
  });
});
