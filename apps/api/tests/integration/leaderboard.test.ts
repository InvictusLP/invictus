import { leaderboardPageSchema } from '@invictus/contracts';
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

describe('leaderboard', () => {
  let database: TestDatabase;
  let owner: pg.Pool;
  let reader: pg.Pool;
  let redis: Redis;
  let app: FastifyInstance;

  const get = (session: Opened, query = '') =>
    app.inject({
      method: 'GET',
      url: `/v1/me/rewards/leaderboard${query}`,
      headers: { cookie: `__Host-invictus_session=${session.cookie}`, origin: webOrigin },
    });
  const snapshot = async (entries: { rank: number; principal: string; public: string; points: number }[]) => {
    const snap = await owner.query<{ id: string }>(
      "INSERT INTO reward.leaderboard_snapshots (taken_at) VALUES (timestamptz '2026-01-02') RETURNING id",
    );
    for (const e of entries)
      await owner.query(
        `INSERT INTO reward.leaderboard_entries (snapshot_id, rank, principal_id, public_id, tier, points_trading, points_referral, points_total)
         VALUES ($1, $2, $3, $4, 2, $5, 0, $5)`,
        [snap.rows[0]?.id, e.rank, e.principal, e.public, e.points],
      );
  };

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

  it('is 503 before any snapshot', async () => {
    const me = await openSession(reader, redis, 'did:privy:lb-none');
    expect((await get(me)).statusCode).toBe(503);
  });

  it('serves the newest snapshot by pseudonym, with the own place, listed or not, and no account id', async () => {
    const a = await openSession(reader, redis, 'did:privy:lb-a');
    const b = await openSession(reader, redis, 'did:privy:lb-b');
    const out = await openSession(reader, redis, 'did:privy:lb-out');
    const pub = async (p: string) =>
      (await owner.query<{ public_id: string }>('SELECT public_id FROM users.principals WHERE id = $1', [p])).rows[0]
        ?.public_id ?? '';
    await snapshot([
      { rank: 1, principal: b.principal, public: await pub(b.principal), points: 90 },
      { rank: 2, principal: a.principal, public: await pub(a.principal), points: 40 },
    ]);
    await owner.query('INSERT INTO reward.totals (principal_id, points_trading) VALUES ($1, 5)', [out.principal]);
    const mine = leaderboardPageSchema.parse((await get(a)).json());
    expect(mine.rows.map((r) => [r.rank, r.total])).toEqual([
      [1, '90'],
      [2, '40'],
    ]);
    expect(mine.me).toMatchObject({ rank: 2, total: '40', listed: true });
    expect(mine.nextCursor).toBeNull();
    const body = JSON.stringify((await get(a)).json());
    for (const p of [a.principal, b.principal, out.principal]) expect(body).not.toContain(p);
    expect(leaderboardPageSchema.parse((await get(out)).json()).me).toMatchObject({
      rank: null,
      total: '5',
      listed: false,
    });
    expect(leaderboardPageSchema.parse((await get(a, '?cursor=1')).json()).rows.map((r) => r.rank)).toEqual([2]);
    expect((await get(a, '?cursor=x')).statusCode).toBe(400);
  });
});
