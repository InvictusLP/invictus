import { leaderboardPageSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const get = (session: Opened, path: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/me/rewards/${path}${query}`,
    headers: { cookie: `__Host-invictus_session=${session.cookie}` },
  });

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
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

describe('listLeaderboard', () => {
  it('answers 503 before a snapshot, then the latest ranking in pages with the account’s own place', async () => {
    const a = await openSession(reader, redis, 'did:privy:ranked');
    const b = await openSession(reader, redis, 'did:privy:unranked');
    expect((await get(a, 'leaderboard')).statusCode).toBe(503);

    const snapshots = await owner.query<{ id: string }>(
      "INSERT INTO reward.leaderboard_snapshots (taken_at) VALUES ('2026-01-01'), ('2026-02-01') RETURNING id",
    );
    const [, latest] = snapshots.rows;
    const ids = (
      await owner.query<{ id: string; public_id: string }>(
        'SELECT id, public_id FROM users.principals WHERE id = ANY($1)',
        [[a.principal, b.principal]],
      )
    ).rows;
    const mine = ids.find((row) => row.id === a.principal)?.public_id;
    // 52 other entries, the account at rank 1 of the latest snapshot; the old snapshot ranks someone else first.
    for (let n = 1; n <= 52; n++) {
      const entry =
        n === 1
          ? a.principal
          : (await owner.query<{ id: string }>('INSERT INTO users.principals (id) VALUES (uuidv7()) RETURNING id'))
              .rows[0]?.id;
      await owner.query(
        `INSERT INTO reward.leaderboard_entries (snapshot_id, rank, principal_id, public_id, tier, points_trading,
           points_referral, points_total)
         SELECT $1, $2, p.id, p.public_id, 1, 100 - $2, 5, 105 - $2 FROM users.principals p WHERE p.id = $3`,
        [latest?.id, n, entry],
      );
    }
    const first = leaderboardPageSchema.parse((await get(a, 'leaderboard')).json());
    expect(first.rows).toHaveLength(50);
    expect(first.nextCursor).toBe('50');
    expect(first.rows[0]).toMatchObject({ rank: 1, id: mine, total: '104', trading: '99', referral: '5' });
    expect(first.asOf).toBe(Date.parse('2026-02-01') / 1000);
    expect(first.me).toEqual({ id: mine, rank: 1, total: '104', listed: true });
    const rest = leaderboardPageSchema.parse((await get(a, 'leaderboard', '?cursor=50')).json());
    expect(rest.rows.map((row) => row.rank)).toEqual([51, 52]);
    expect(rest.nextCursor).toBeNull();
    // An account outside the ranking is not listed and its place is null; its id is its own.
    const outside = leaderboardPageSchema.parse((await get(b, 'leaderboard')).json());
    expect(outside.me).toMatchObject({ rank: null, listed: false, total: '0' });
    expect(outside.rows.map((row) => row.id)).not.toContain(outside.me.id);
    expect((await get(a, 'leaderboard', '?cursor=x')).statusCode).toBe(400);
  });
});
