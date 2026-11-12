import { randomUUID } from 'node:crypto';
import { settingsDocumentSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { type ApiSettings, defaultSettings, settingsSchemas } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;
let preferences: ApiSettings['api.preferences'] = defaultSettings['api.preferences'];

const { defaults } = defaultSettings['api.preferences'];

const get = (session: Opened) =>
  app.inject({ url: '/v1/me/settings', headers: { cookie: `__Host-invictus_session=${session.cookie}` } });
const patch = (session: Opened, revision: number, changes: unknown) =>
  app.inject({
    method: 'PATCH',
    url: '/v1/me/settings',
    headers: {
      cookie: `__Host-invictus_session=${session.cookie}`,
      origin: webOrigin,
      'idempotency-key': randomUUID(),
    },
    payload: { revision, changes } as object,
  });
const stored = async (principal: string) =>
  (
    await owner.query('SELECT data, revision::int AS revision FROM settings.preferences WHERE principal_id = $1', [
      principal,
    ])
  ).rows[0];

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({ ...serverBase.settings(), 'api.preferences': preferences }),
    kind: 'public',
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

describe('getSettings', () => {
  it('answers the defaults, their bounds and revision 0 before anything is changed', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-fresh');
    const res = await get(a);
    expect(res.statusCode).toBe(200);
    const document = settingsDocumentSchema.parse(res.json());
    expect(document.settings).toEqual(defaults);
    expect(document.defaults).toEqual(defaults);
    expect(document.bounds).toEqual(defaultSettings['api.preferences'].bounds);
    expect(document.revision).toBe(0);
    expect(await stored(a.principal)).toBeUndefined();
  });

  it('is refused without a session', async () => {
    expect((await app.inject({ url: '/v1/me/settings' })).statusCode).toBe(401);
  });
});

describe('updateSettings', () => {
  it('enforces configured options before any write, including special values and resets', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-options');
    preferences = settingsSchemas['api.preferences'].parse({
      defaults,
      bounds: {
        ...defaultSettings['api.preferences'].bounds,
        priority: { options: ['standard', 'fast'] },
        deadlineSeconds: { options: ['60', '120'] },
        exitAsset: { options: ['auto', 'native'] },
        displayCurrency: { options: ['USD'] },
        slippagePercent: { options: ['auto', '1'] },
        maxGasUsd: { options: [defaults.maxGasUsd] },
      },
    });
    try {
      for (const changes of [
        { priority: 'turbo' },
        { deadlineSeconds: 30 },
        { exitAsset: 'stable' },
        { displayCurrency: 'EUR' },
        { slippagePercent: '2' },
        { maxGasUsd: 'off' },
        { priority: 'fast', deadlineSeconds: 300 },
      ]) {
        const res = await patch(a, 0, changes);
        expect([res.statusCode, res.json().code]).toEqual([400, 'out_of_bounds']);
        for (const error of res.json().errors) expect(error.field).toMatch(/^body\.changes\./);
        expect(await stored(a.principal)).toBeUndefined();
      }
      expect((await patch(a, 0, { priority: 'fast', deadlineSeconds: 120, slippagePercent: '1' })).statusCode).toBe(
        200,
      );
      const before = await stored(a.principal);
      expect((await patch(a, 1, { priority: 'turbo' })).statusCode).toBe(400);
      expect(await stored(a.principal)).toEqual(before);
      expect((await patch(a, 1, { priority: null, deadlineSeconds: null, slippagePercent: null })).statusCode).toBe(
        200,
      );
      expect((await stored(a.principal)).data).toEqual({});
      expect(settingsDocumentSchema.parse((await get(a)).json()).settings).toEqual(defaults);
    } finally {
      preferences = defaultSettings['api.preferences'];
    }
  });

  it('persists no gas limit separately from a reset to the default', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-no-gas-limit');
    const res = await patch(a, 0, { maxGasUsd: 'off' });
    expect(res.statusCode).toBe(200);
    expect(settingsDocumentSchema.parse(res.json()).settings.maxGasUsd).toBeNull();
    expect((await stored(a.principal)).data).toEqual({ maxGasUsd: null });
    const read = settingsDocumentSchema.parse((await get(a)).json());
    expect(read.settings.maxGasUsd).toBeNull();
    expect((await patch(a, read.revision, { maxGasUsd: null })).statusCode).toBe(200);
    expect((await stored(a.principal)).data).toEqual({});
    expect(settingsDocumentSchema.parse((await get(a)).json()).settings.maxGasUsd).toBe(defaults.maxGasUsd);
  });

  it('changes some settings, stores only those, and lifts the revision by one', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-change');
    const alerts = { ...defaults.alerts, feesReady: true };
    const res = await patch(a, 0, { slippagePercent: '1', alerts, explorers: { base: 'basescan' } });
    expect(res.statusCode).toBe(200);
    const document = settingsDocumentSchema.parse(res.json());
    expect(document.revision).toBe(1);
    expect(document.settings).toEqual({ ...defaults, slippagePercent: '1', alerts, explorers: { base: 'basescan' } });
    expect(document.defaults).toEqual(defaults);
    expect(await stored(a.principal)).toEqual({
      data: { slippagePercent: '1', alerts, explorers: { base: 'basescan' } },
      revision: 1,
    });
    // `asOf` is the clock's second at each read, so the two answers may straddle a second.
    const before = Math.floor(Date.now() / 1000);
    const read = await get(a);
    const after = Math.floor(Date.now() / 1000);
    const readDocument = settingsDocumentSchema.parse(read.json());
    expect(readDocument.asOf).toBeGreaterThanOrEqual(before);
    expect(readDocument.asOf).toBeLessThanOrEqual(after);
    expect(readDocument).toEqual({ ...document, asOf: expect.any(Number) });
  });

  it('resets a field to its default with null, and the row forgets it', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-reset');
    await patch(a, 0, { slippagePercent: '1', priceImpactPercent: '5' });
    const res = await patch(a, 1, { slippagePercent: null });
    const document = settingsDocumentSchema.parse(res.json());
    expect(document.revision).toBe(2);
    expect(document.settings.slippagePercent).toBe('auto');
    expect(document.settings.priceImpactPercent).toBe('5');
    expect((await stored(a.principal)).data).toEqual({ priceImpactPercent: '5' });
  });

  it('refuses a stale revision with 409 and changes nothing', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-stale');
    await patch(a, 0, { priority: 'fast' });
    for (const revision of [0, 2]) {
      const res = await patch(a, revision, { priority: 'turbo' });
      expect([res.statusCode, res.json().code]).toEqual([409, 'stale_revision']);
    }
    expect(await stored(a.principal)).toEqual({ data: { priority: 'fast' }, revision: 1 });
  });

  it('lets one of two first changes made on revision 0 win', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-race');
    const results = await Promise.all([patch(a, 0, { priority: 'fast' }), patch(a, 0, { priority: 'turbo' })]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect((await stored(a.principal)).revision).toBe(1);
  });

  it('refuses a value outside its range, whatever else the change holds, and writes nothing', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-bounds');
    for (const changes of [
      { slippagePercent: '50.01' },
      { slippagePercent: '0.009' },
      { maxSwapLossPercent: '10.5' },
      { maxGasUsd: '1001' },
      { priceImpactPercent: '0', priority: 'fast' },
    ]) {
      const res = await patch(a, 0, changes);
      expect([res.statusCode, res.json().code]).toEqual([400, 'out_of_bounds']);
    }
    expect(await stored(a.principal)).toBeUndefined();
    expect(
      (await patch(a, 0, { slippagePercent: 'auto', maxGasUsd: '1000', swapSlippagePercent: '0.01' })).statusCode,
    ).toBe(200);
  });

  it('refuses a shape the contract does not allow: an unknown field, an empty change, a deadline off the list', async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-shape');
    for (const changes of [{ theme: 'dark' }, {}, { deadlineSeconds: 45 }, { displayCurrency: 'usd' }]) {
      expect((await patch(a, 0, changes)).statusCode).toBe(400);
    }
    expect(await stored(a.principal)).toBeUndefined();
  });

  it("keeps one account's settings away from another's", async () => {
    const a = await openSession(reader, redis, 'did:privy:settings-owner');
    const b = await openSession(reader, redis, 'did:privy:settings-other');
    await patch(a, 0, { priority: 'turbo' });
    const document = settingsDocumentSchema.parse((await get(b)).json());
    expect(document.settings).toEqual(defaults);
    expect(document.revision).toBe(0);
    expect((await patch(b, 0, { priority: 'fast' })).statusCode).toBe(200);
    expect((await stored(a.principal)).data).toEqual({ priority: 'turbo' });
  });
});
