import { exchangeRatesSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = new pg.Pool({ connectionString: database.url, max: 2 });
  reader = new pg.Pool({ connectionString: database.url, max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
  await owner.query(`
    INSERT INTO asset.fiat_rates (currency, rate, observed_at) VALUES
      ('EUR', 0.92, now()), ('IDR', 16250.5, now() - interval '1 day'),
      ('NAN', 'NaN', now()), ('INF', 'Infinity', now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('getExchangeRates', () => {
  it('lists the stored rates, leaving out a non-finite one, stale past the bound, naming no source it does not hold', async () => {
    const res = await app.inject('/v1/rates');
    expect(res.statusCode).toBe(200);
    expect(exchangeRatesSchema.safeParse(res.json()).success).toBe(true);
    expect(res.json()).toMatchObject({
      base: 'USD',
      rates: [
        { currency: 'EUR', perUsd: { status: 'exact', value: '0.92' } },
        { currency: 'IDR', perUsd: { status: 'stale', value: '16250.5' } },
      ],
      source: null,
    });
  });

  it('changes its ETag when a stored rate changes within the same time bucket', async () => {
    const before = (await app.inject('/v1/rates')).headers.etag;
    await owner.query(
      "UPDATE asset.fiat_rates SET rate = 0.93, observed_at = now() + interval '1 second' WHERE currency = 'EUR'",
    );
    const after = await app.inject({ url: '/v1/rates', headers: { 'if-none-match': String(before) } });
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(before);
  });
});
