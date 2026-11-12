import { referredPageSchema } from '@invictus/contracts';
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

describe('referred users', () => {
  let database: TestDatabase;
  let owner: pg.Pool;
  let reader: pg.Pool;
  let redis: Redis;
  let app: FastifyInstance;

  const get = (session: Opened, query = '') =>
    app.inject({
      method: 'GET',
      url: `/v1/me/rewards/referred${query}`,
      headers: { cookie: `__Host-invictus_session=${session.cookie}`, origin: webOrigin },
    });
  /** `referrer` earned from `referred`, `n` seconds into the day; depth 1 is direct. */
  const refer = (referrer: string, referred: string, n: number, depth: 1 | 2 = 1, points = 10) =>
    owner.query(
      `INSERT INTO reward.referral_links (referrer_id, referred_id, depth, points, earned_usd, attached_at)
       VALUES ($1, $2, $3, $4, '1.50', timestamptz '2026-01-01' + $5 * interval '1 second')`,
      [referrer, referred, depth, points, n],
    );

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'));
    owner = database.pool({ max: 2 });
    reader = database.pool({ max: 4, options: '-c role=api' });
    redis = new Redis(inject('redisUrl'));
    app = await buildServer({
      ...serverBase,
      settings: () => defaultSettings,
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

  it("lists only the caller's referrals, newest first, masked, with stored figures", async () => {
    const me = await openSession(reader, redis, 'did:privy:ref-me');
    const other = await openSession(reader, redis, 'did:privy:ref-other');
    const a = await openSession(reader, redis, 'did:privy:ref-a');
    const b = await openSession(reader, redis, 'did:privy:ref-b');
    await owner.query("UPDATE users.principals SET username = 'alice', username_set_at = now() WHERE id = $1", [
      a.principal,
    ]);
    await refer(me.principal, a.principal, 1);
    await refer(me.principal, b.principal, 2, 2, 7);
    await refer(other.principal, a.principal, 3);
    const page = referredPageSchema.parse((await get(me)).json());
    expect(page.rows.map((row) => [row.handle, row.kind, row.points, row.earnedUsd])).toEqual([
      [null, 'indirect', '7', '1.50'],
      ['alice', 'direct', '10', '1.50'],
    ]);
    expect(page.nextCursor).toBeNull();
    expect(JSON.stringify(page)).not.toContain(a.principal);
    const theirs = referredPageSchema.parse((await get(other)).json());
    expect(theirs.rows).toHaveLength(1);
  });

  it('gives no handle for a user who is no longer active, an empty page for none, and 400 for a bad cursor', async () => {
    const me = await openSession(reader, redis, 'did:privy:ref-me2');
    const gone = await openSession(reader, redis, 'did:privy:ref-gone');
    await owner.query(
      "UPDATE users.principals SET username = 'gone_user', username_set_at = now(), status = 'closed', closed_at = now() WHERE id = $1",
      [gone.principal],
    );
    await refer(me.principal, gone.principal, 1);
    expect(referredPageSchema.parse((await get(me)).json()).rows[0]?.handle).toBeNull();
    const none = await openSession(reader, redis, 'did:privy:ref-none');
    expect(referredPageSchema.parse((await get(none)).json()).rows).toEqual([]);
    expect((await get(me, '?cursor=x')).statusCode).toBe(400);
  });
});
