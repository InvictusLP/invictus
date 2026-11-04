import { describe, expect, it } from 'vitest';
import { bareServer, operationOf, serve } from '../../tests/fakes/hooks.ts';
import type { CallerIdentity } from './gate.ts';
import { registerRequire } from './require.ts';

async function call(caller: CallerIdentity, url: string) {
  const app = bareServer();
  app.addHook('preHandler', async (request) => {
    request.caller = caller;
  });
  registerRequire(app, new Map(['getNetworkStatus', 'getMe', 'listDeliveries'].map((id) => [id, operationOf(id)])));
  for (const id of ['getNetworkStatus', 'getMe', 'listDeliveries']) serve(app, id, async () => ({}));
  await app.ready();
  return app.inject(url);
}
const anon: CallerIdentity = { kind: 'anon', ip: '203.0.113.7' };
const session: CallerIdentity = { kind: 'session', principal: 'p1', touch: false };
const service: CallerIdentity = { kind: 'service' };

describe('require', () => {
  it('lets anyone read an open operation', async () => {
    expect((await call(anon, '/v1/network')).statusCode).toBe(200);
  });

  it('refuses an anonymous caller of a session operation with 401', async () => {
    const res = await call(anon, '/v1/me');
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('unauthenticated');
  });

  it('lets a session caller read its own operation', async () => {
    expect((await call(session, '/v1/me')).statusCode).toBe(200);
  });

  it('refuses a caller the entry does not list with 403 web_only and a web path', async () => {
    const res = await call(session, '/v1/telegram/deliveries');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'web_only', webPath: '/' });
  });

  it('lets the service caller reach a service operation', async () => {
    expect((await call(service, '/v1/telegram/deliveries')).statusCode).toBe(200);
  });
});
