import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';

async function server() {
  const app = bareServer();
  serve(app, 'listPools', async (_ctx, input) => ({ seen: input }));
  serve(app, 'createSession', async (_ctx, input) => ({ seen: input }));
  await app.ready();
  return app;
}

describe('input', () => {
  it('refuses an unknown query key as a 400 problem naming the field', async () => {
    const res = await (await server()).inject('/v1/pools?nonsense=1');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ status: 400, code: 'invalid_input' });
    expect(res.json().errors[0].field).toBe('query');
  });

  it('refuses a body that breaks its schema', async () => {
    const res = await (await server()).inject({ method: 'POST', url: '/v1/session', payload: { nonsense: true } });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors.length).toBeGreaterThan(0);
  });

  it('hands the handler the parsed query with its defaults filled', async () => {
    const res = await (await server()).inject('/v1/pools');
    expect(res.statusCode).toBe(200);
    expect(res.json().seen.query).toBeTypeOf('object');
  });
});
