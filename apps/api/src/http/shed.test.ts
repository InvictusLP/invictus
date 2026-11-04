import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { settings } from '../../tests/fakes/services.ts';
import { registerShed } from './shed.ts';

async function server(waitingCount: number, shed = settings()['api.shed']) {
  const app = bareServer();
  await registerShed(app, { waitingCount }, () => shed);
  serve(app, 'getNetworkStatus', async () => ({}));
  app.get('/livez', async () => ({ status: 'ok' }));
  await app.ready();
  return app;
}

describe('shed', () => {
  it('serves while nothing is under pressure', async () => {
    expect((await (await server(0)).inject('/v1/network')).statusCode).toBe(200);
  });

  it('answers 503 with Retry-After when requests wait for a connection', async () => {
    const res = await (await server(21)).inject('/v1/network');
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('1');
    expect(res.json()).toMatchObject({ status: 503, code: 'overloaded', retryAfterSeconds: 1 });
  });

  it('answers 503 when the heap is over its limit', async () => {
    const app = await server(0, { ...settings()['api.shed'], maxHeapUsedBytes: 1, retryAfterSeconds: 2 });
    // Any heap is above one byte; under-pressure samples it once a second.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const res = await app.inject('/v1/network');
    expect(res.statusCode).toBe(503);
    expect(res.json().retryAfterSeconds).toBe(2);
  });

  it('keeps the probes answerable under pressure', async () => {
    expect((await (await server(99)).inject('/livez')).statusCode).toBe(200);
  });
});
