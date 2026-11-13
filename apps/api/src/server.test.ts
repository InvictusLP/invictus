import { operations } from '@invictus/contracts';
import { systemClock } from '@invictus/observability';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fakeServices, serverBase, silentLog, webOrigin } from '../tests/fakes/services.ts';
import { createResponseCache } from './cache/store.ts';
import { bind, handler } from './http/bind.ts';
import type { Attention } from './live/attention.ts';
import { buildServer } from './server.ts';
import { defaultSettings } from './settings.ts';

const get = async (
  kind: 'public' | 'internal',
  url: string,
  alive = () => true,
  draining = false,
  headers: Record<string, string> = {},
) => {
  const app = await buildServer({
    kind,
    services: fakeServices(alive),
    log: silentLog,
    lifecycle: { draining },
    ...serverBase,
  });
  return app.inject({ url, headers });
};

const bearer = { authorization: `Bearer ${serverBase.serviceToken}` };

describe('probes', () => {
  it('answers /livez while the process runs, even when a store is down', async () => {
    expect((await get('public', '/livez', () => false)).statusCode).toBe(200);
  });

  it('answers /readyz 200 when the stores answer', async () => {
    expect((await get('public', '/readyz')).statusCode).toBe(200);
  });

  it('answers /readyz 503 when a store does not answer', async () => {
    expect((await get('public', '/readyz', () => false)).statusCode).toBe(503);
  });

  it('answers /readyz 503 while draining', async () => {
    expect((await get('public', '/readyz', () => true, true)).statusCode).toBe(503);
  });
});

describe('listeners', () => {
  it('answers an unbuilt operation with a 501 problem that is never cached', async () => {
    const res = await get(
      'public',
      '/v1/pools/base/uniswap/v3/main/0x0000000000000000000000000000000000000001/zap-quote',
    );
    expect(res.statusCode).toBe(501);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ status: 501, code: 'not_implemented' });
  });

  it('serves a service-only operation on the internal listener and not on the public one', async () => {
    // Routed on the internal listener: it reaches its handler, which is 503 here since no chat key is configured.
    expect((await get('internal', '/v1/telegram/deliveries', () => true, false, bearer)).statusCode).toBe(503);
    expect((await get('public', '/v1/telegram/deliveries')).statusCode).toBe(404);
  });

  it('converts path templates to route parameters', async () => {
    expect((await get('public', '/v1/pools/ethereum/uniswap/v3/main/0xabc/zap-quote')).statusCode).toBe(501);
  });
});

describe('bind', () => {
  it('runs a bound handler with the context and answers with the operation status', async () => {
    const app = Fastify();
    app.decorateRequest('input', null);
    const operation = operations.find(({ operationId }) => operationId === 'getNetworkStatus');
    if (!operation) throw new Error('getNetworkStatus missing');
    const services = fakeServices();
    const bound = handler('getNetworkStatus', async (ctx) => {
      expect(ctx.services).toBe(services);
      return { chains: [], asOf: 1 };
    });
    bind(
      app,
      operation,
      bound,
      {
        services,
        log: silentLog,
        webOrigin,
        settings: () => defaultSettings,
        clock: systemClock,
        attention: {} as Attention,
        env: 'local',
      },
      createResponseCache(() => defaultSettings['api.cache']),
    );
    const res = await app.inject('/v1/network');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ chains: [], asOf: 1 });
  });
});
