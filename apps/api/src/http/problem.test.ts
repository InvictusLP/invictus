import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { silentLog } from '../../tests/fakes/services.ts';
import { AppError, registerProblems } from './problem.ts';

function app() {
  const server = Fastify({ loggerInstance: silentLog });
  registerProblems(server);
  server.get('/app-error', async () => {
    throw new AppError(429, 'rate_limited', 'Too many requests', { retryAfterSeconds: 3 });
  });
  server.get('/boom', async () => {
    throw new Error('secret database detail');
  });
  server.post('/json', async () => ({}));
  return server;
}

describe('problems', () => {
  it('answers an AppError as its problem with the Retry-After header and a trace instance', async () => {
    const res = await app().inject('/app-error');
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('3');
    expect(res.json()).toMatchObject({ status: 429, code: 'rate_limited', retryAfterSeconds: 3 });
    expect(res.json().instance).toMatch(/^urn:trace:/);
  });

  it('answers an unknown error as a 500 that leaks nothing', async () => {
    const res = await app().inject('/boom');
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret');
    expect(res.json()).toMatchObject({ status: 500, code: 'internal_error' });
  });

  it('answers a framework 4xx by its status', async () => {
    const res = await app().inject({
      method: 'POST',
      url: '/json',
      payload: '{',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_request');
  });

  it('answers an unmatched route as a 404 problem', async () => {
    const res = await app().inject('/nothing');
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });
});
