import { operations } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = new pg.Pool({ connectionString: database.url, max: 2 });
  // The api connects as its own role, so a missing grant fails here as it would in production.
  reader = new pg.Pool({ connectionString: database.url, max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  const services = { pool: reader, redis, ping: async () => true } as unknown as Services;
  app = await buildServer({
    ...serverBase,
    // The burst test sends 100 requests from one address.
    settings: () => ({
      ...defaultSettings,
      'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
    }),
    kind: 'public',
    services,
    log: silentLog,
    lifecycle: { draining: false },
  });
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true),
             (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000, true),
             (3, 'eip155:10', 'optimism', 'evm', 'Optimism', 1, 64, 20000, false);
    INSERT INTO asset.tokens (chain_no, vm, standard, symbol) VALUES (1, 'evm', 'native', 'ETH');
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at)
      SELECT token_id, 3500.25, 'exact', now() FROM asset.tokens WHERE chain_no = 1;
    INSERT INTO network.heads (chain_no, swap_gas_usd, updated_at) VALUES (1, 0.0123, now());
    INSERT INTO network.rpc_health (chain_no, provider, name, latency_ms, checked_at)
      VALUES (1, 'alchemy', 'Alchemy', 42, now()), (1, 'drpc', 'dRPC', NULL, now());
    INSERT INTO content.announcements (release_version, published_at) VALUES ('0.1.0', now() - interval '1 hour');
    INSERT INTO content.announcement_slides (announcement_id, seq, title, body)
      SELECT id, 0, 'Welcome', 'INVICTUS is live.' FROM content.announcements;
    INSERT INTO content.banners (level, message, starts_at) VALUES
      ('info', 'Scheduled maintenance on Friday.', now() - interval '1 day'),
      ('warning', 'Not started yet.', now() + interval '1 day'),
      ('critical', '${'x'.repeat(250)}', now() - interval '1 day');
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const schemaOf = (id: string) => operations.find(({ operationId }) => operationId === id)?.response.schema;

describe.each([
  ['getNetworkStatus', '/v1/network'],
  ['listAnnouncements', '/v1/announcements'],
])('%s', (id, url) => {
  // The answer is versioned by a TTL epoch: a frozen clock keeps each test's requests inside one epoch.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('answers 200 in its registry schema, with max-age and an ETag', async () => {
    const res = await app.inject(url);
    expect(res.statusCode).toBe(200);
    expect(schemaOf(id)?.safeParse(res.json()).success).toBe(true);
    expect(res.headers['cache-control']).toMatch(/^public, max-age=\d+, stale-while-revalidate=\d+$/);
    expect(res.headers.etag).toBeTruthy();
  });

  it('is a 304 for a repeated ETag', async () => {
    const { etag } = (await app.inject(url)).headers;
    const res = await app.inject({ url, headers: { 'if-none-match': String(etag) } });
    expect(res.statusCode).toBe(304);
  });

  it('runs no query for 100 concurrent repeats of a kept answer', async () => {
    await app.inject(url);
    const spy = vi.spyOn(reader, 'query');
    await Promise.all(Array.from({ length: 100 }, () => app.inject(url)));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('getNetworkStatus', () => {
  it('lists the enabled chains that have a native symbol, with exact figures and honest gaps', async () => {
    const body = (await app.inject('/v1/network')).json();
    expect(body.chains).toHaveLength(1);
    const [base] = body.chains;
    expect(base.chain).toBe('eip155:8453');
    expect(base.native).toMatchObject({ symbol: 'ETH', priceUsd: { status: 'exact', value: '3500.25' } });
    expect(base.gasUsd).toMatchObject({ status: 'exact', value: '0.0123' });
    expect(base.rpcs.map((rpc: { id: string }) => rpc.id)).toEqual(['alchemy', 'drpc']);
    expect(base.rpcs[1].latencyMs).toEqual({ status: 'unavailable', reason: 'the last check failed' });
  });
});

describe('listAnnouncements', () => {
  it('serves the current slides and the banners that apply, leaving out one over the contract bound', async () => {
    const body = (await app.inject('/v1/announcements')).json();
    expect(body.version).toBe('0.1.0');
    expect(body.updates.map((update: { title: string }) => update.title)).toEqual(['Welcome']);
    expect(body.banners.map((banner: { message: string }) => banner.message)).toEqual([
      'Scheduled maintenance on Friday.',
    ]);
  });
});
