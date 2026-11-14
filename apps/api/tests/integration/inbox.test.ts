import { inboxPageSchema, inboxUnreadSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

describe.each(['api', 'postgres'])('inbox with database role %s', (role) => {
  let database: TestDatabase;
  let owner: pg.Pool;
  let reader: pg.Pool;
  let redis: Redis;
  let app: FastifyInstance;

  let keys = 0;
  const call = (session: Opened, method: 'GET' | 'PATCH', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      ...(payload && { payload }),
      headers: {
        cookie: `__Host-invictus_session=${session.cookie}`,
        origin: webOrigin,
        ...(method !== 'GET' && { 'idempotency-key': `inbox-key-${++keys}` }),
      },
    });
  const page = async (session: Opened, query = '') =>
    inboxPageSchema.parse((await call(session, 'GET', `/v1/me/inbox${query}`)).json());
  /** Notification n of the account, n seconds after the start of the day: the larger n is the newer. */
  const notify = async (principal: string, n: number, href: string | null = '/pool/x', subject: string | null = null) =>
    owner.query(
      `INSERT INTO alert.notifications (principal_id, kind, title, href, subject, created_at)
     VALUES ($1, 'info', $2, $3, $4, timestamptz '2026-01-01' + $5 * interval '1 second') RETURNING public_id`,
      [principal, `note ${n}`, href, subject, n],
    );

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'));
    owner = database.pool({ max: 2 });
    reader = database.pool({ max: 4, options: `-c role=${role}` });
    redis = new Redis(inject('redisUrl'));
    app = await buildServer({
      ...serverBase,
      settings: () => ({
        ...defaultSettings,
        'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
      }),
      kind: 'public' as const,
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

  describe('inbox', () => {
    it('lists newest first in pages, counts the unread, and filters to them', async () => {
      const a = await openSession(reader, redis, 'did:privy:inbox');
      const ids = [];
      for (let n = 1; n <= 5; n++) ids.push((await notify(a.principal, n)).rows[0].public_id);
      const first = await page(a, '?limit=2');
      expect(first.items.map((item) => item.title)).toEqual(['note 5', 'note 4']);
      expect(first.unread).toBe(5);
      expect(first.nextCursor).toBe('2');
      const next = await page(a, `?limit=2&cursor=${first.nextCursor}`);
      expect(next.items.map((item) => item.title)).toEqual(['note 3', 'note 2']);
      expect((await page(a, '?limit=2&cursor=4')).nextCursor).toBeNull();

      const read = await call(a, 'PATCH', '/v1/me/inbox', { ids: [ids[4], ids[3]] });
      expect(inboxUnreadSchema.parse(read.json())).toEqual({ unread: 3 });
      expect((await page(a, '?unread=true')).items.map((item) => item.title)).toEqual(['note 3', 'note 2', 'note 1']);
      expect(inboxUnreadSchema.parse((await call(a, 'PATCH', '/v1/me/inbox', { ids: [ids[4]] })).json())).toEqual({
        unread: 3,
      });
      expect(inboxUnreadSchema.parse((await call(a, 'PATCH', '/v1/me/inbox', { all: true })).json())).toEqual({
        unread: 0,
      });
      expect((await page(a)).items.every((item) => item.read)).toBe(true);
    });

    it('serves only a link of the web’s own origin, else the alerts page', async () => {
      const a = await openSession(reader, redis, 'did:privy:inbox-links');
      const links = [
        '/pool/x?y=1',
        'https://evil.example/x',
        '//evil.example/x',
        'javascript:alert(1)',
        null,
        '/\\evil.example/x',
        '/\t/evil.example/x',
        '/\n/evil.example/x',
        '/a/..//evil.example/x',
        '/pool/../alerts?x=1#latest',
        `/${'a'.repeat(299)}//evil.example`,
        '/%E2%9C%93',
      ];
      for (const [n, href] of links.entries()) await notify(a.principal, n, href);
      const hrefs = (await page(a)).items.map((item) => item.href).reverse();
      expect(hrefs).toEqual([
        '/pool/x?y=1',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts',
        '/alerts?x=1#latest',
        `/${'a'.repeat(299)}`,
        '/%E2%9C%93',
      ]);
    });

    it('shows and marks only the account’s own notifications, with its subject', async () => {
      const a = await openSession(reader, redis, 'did:privy:inbox-a');
      const b = await openSession(reader, redis, 'did:privy:inbox-b');
      const mine = (await notify(a.principal, 1, '/x', 'pool:chain:0xabc')).rows[0].public_id;
      expect((await page(b)).items).toEqual([]);
      expect((await page(b)).unread).toBe(0);
      expect(inboxUnreadSchema.parse((await call(b, 'PATCH', '/v1/me/inbox', { ids: [mine] })).json())).toEqual({
        unread: 0,
      });
      await notify(b.principal, 2);
      expect((await page(b, '?unread=true')).items.map((item) => item.title)).toEqual(['note 2']);
      expect(inboxUnreadSchema.parse((await call(b, 'PATCH', '/v1/me/inbox', { all: true })).json())).toEqual({
        unread: 0,
      });
      expect((await page(b)).items[0]?.read).toBe(true);
      const seen = await page(a);
      expect(seen.unread).toBe(1);
      expect(seen.items[0]).toMatchObject({ read: false, subject: { type: 'pool', id: 'chain:0xabc' } });
    });
  });
});
