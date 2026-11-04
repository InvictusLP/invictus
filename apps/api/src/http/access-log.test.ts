import Fastify, { type FastifyBaseLogger } from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerAccessLog } from './access-log.ts';

type Line = Record<string, unknown>;

async function server(oneIn: number) {
  const lines: Line[] = [];
  const log = {
    level: 'info',
    info: (fields: Line, message: string) => message === 'request' && lines.push(fields),
    child: () => log,
  } as unknown as FastifyBaseLogger;
  for (const level of ['fatal', 'error', 'warn', 'debug', 'trace', 'silent']) {
    (log as unknown as Record<string, () => void>)[level] = () => undefined;
  }
  const app = Fastify({ loggerInstance: log, genReqId: () => '00000001deadbeef' });
  app.decorateRequest('caller', null as never);
  app.decorateRequest('cacheResult', null as never);
  registerAccessLog(app, () => oneIn);
  app.get('/v1/read', { config: { operationId: 'getThing' } }, async (request) => {
    request.cacheResult = 'hit';
    return { ok: true };
  });
  app.get('/v1/fail', { config: { operationId: 'failThing' } }, async (_request, reply) => reply.code(429).send({}));
  app.post('/v1/write', { config: { operationId: 'writeThing' } }, async () => ({ ok: true }));
  app.get('/livez', async () => ({ status: 'ok' }));
  await app.ready();
  return { app, lines };
}

describe('access log', () => {
  it('writes one wide line with status, duration, cache, bytes and cf-ray', async () => {
    const { app, lines } = await server(1);
    await app.inject({ url: '/v1/read', headers: { 'cf-ray': 'ray-1' } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ status: 200, cache: 'hit', bytes: 11, cf_ray: 'ray-1' });
    expect(lines[0]?.duration_ms).toBeTypeOf('number');
  });

  it('keeps a successful read one time in N, decided from the trace id', async () => {
    const dropped = await server(2); // 0x00000001 is odd
    await dropped.app.inject('/v1/read');
    expect(dropped.lines).toHaveLength(0);
    const kept = await server(1);
    await kept.app.inject('/v1/read');
    expect(kept.lines).toHaveLength(1);
  });

  it('always keeps an error and a write', async () => {
    const { app, lines } = await server(1_000_000);
    await app.inject('/v1/fail');
    await app.inject({ method: 'POST', url: '/v1/write', payload: {} });
    expect(lines.map((line) => line.status)).toEqual([429, 200]);
  });

  it('never logs a probe', async () => {
    const { app, lines } = await server(1);
    await app.inject('/livez');
    expect(lines).toHaveLength(0);
  });
});
