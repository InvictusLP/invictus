import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { webOrigin } from '../../tests/fakes/services.ts';
import { registerCsrf } from './csrf.ts';

async function server() {
  const app = bareServer();
  registerCsrf(app, webOrigin);
  serve(app, 'createSession', async () => ({}));
  serve(app, 'deleteSession', async () => undefined);
  serve(app, 'getNetworkStatus', async () => ({}));
  await app.ready();
  return app;
}
const write = (headers: Record<string, string>, payload = '{}') => ({
  method: 'POST' as const,
  url: '/v1/session',
  headers,
  payload,
});

describe('csrf', () => {
  it('lets a write from the web origin through', async () => {
    const res = await (await server()).inject({ method: 'DELETE', url: '/v1/session', headers: { origin: webOrigin } });
    expect(res.statusCode).toBe(204);
  });

  it('refuses a write from another origin', async () => {
    const res = await (await server()).inject(
      write({ origin: 'https://evil.test', 'content-type': 'application/json' }),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('cross_site');
  });

  it('refuses a write without an Origin', async () => {
    expect((await (await server()).inject(write({ 'content-type': 'application/json' }))).statusCode).toBe(403);
  });

  it('refuses a cross-site fetch even from the right origin', async () => {
    const headers = { origin: webOrigin, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' };
    expect((await (await server()).inject(write(headers))).statusCode).toBe(403);
  });

  it('refuses a text/plain write', async () => {
    const res = await (await server()).inject(write({ origin: webOrigin, 'content-type': 'text/plain' }, 'x=1'));
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe('unsupported_media_type');
  });

  it('does not check a read', async () => {
    expect((await (await server()).inject('/v1/network')).statusCode).toBe(200);
  });
});
