import cookie from '@fastify/cookie';
import { describe, expect, it } from 'vitest';
import { bareServer, operationOf, serve } from '../../tests/fakes/hooks.ts';
import { serverBase } from '../../tests/fakes/services.ts';
import { bucket, costOf, registerGate } from './gate.ts';

const token = serverBase.serviceToken;

async function server(kind: 'public' | 'internal', reply: unknown[] = ['anon', 0, '', 0]) {
  const app = bareServer();
  // The public listener reads and writes the session cookie with `@fastify/cookie`; the internal one has none.
  if (kind === 'public') await app.register(cookie);
  const redis = { defineCommand: () => undefined, apiGate: async () => reply };
  registerGate(app, {
    kind,
    redis: redis as never,
    env: 'local',
    settings: () => serverBase.settings()['api.gate'],
    serviceToken: token,
    operations: new Map([['getNetworkStatus', operationOf('getNetworkStatus')]]),
  });
  serve(app, 'getNetworkStatus', async () => ({}));
  await app.ready();
  return app;
}

describe('gate', () => {
  it('refuses the service bearer on the public listener with 401', async () => {
    const res = await (await server('public')).inject({
      url: '/v1/network',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('accepts the service bearer on the internal listener and refuses a wrong or missing one', async () => {
    const app = await server('internal');
    expect((await app.inject({ url: '/v1/network', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ url: '/v1/network', headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(401);
    expect((await app.inject('/v1/network')).statusCode).toBe(401);
  });

  it('answers a limited request with 429 and the wait in whole seconds', async () => {
    const res = await (await server('public', ['limit', 1500, '', 0])).inject('/v1/network');
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('2');
    expect(res.json()).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 2 });
  });

  it('answers a revoked or expired session with 401 and drops its cookie', async () => {
    const res = await (await server('public', ['deny', 0, '', 0])).inject('/v1/network');
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('session_ended');
    expect(res.headers['set-cookie']).toMatch(/^__Host-invictus_session=; Max-Age=0; /);
  });
});

describe('cost', () => {
  const gate = serverBase.settings()['api.gate'];
  it('charges the operation its own cost, else a read or a write default', () => {
    expect(costOf(operationOf('searchPools'), gate)).toBe(2);
    expect(costOf(operationOf('getNetworkStatus'), gate)).toBe(1);
    expect(costOf(operationOf('renameWallet'), gate)).toBe(2);
  });

  it('turns a rate and a burst into an interval and a tolerance', () => {
    expect(bucket({ perMinute: 120, burst: 30 })).toEqual({ interval: 500, tolerance: 29 * 500 });
  });
});
