import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { readIdempotency } from './idempotency.ts';

const request = (headers: Record<string, string>, body: unknown = null) =>
  ({ headers, body }) as unknown as FastifyRequest;

describe('idempotency key', () => {
  it('is handed to the write with a hash of the canonical body', () => {
    const a = readIdempotency(request({ 'idempotency-key': 'key-0001' }, { b: 1, a: { d: 2, c: 3 } }));
    const b = readIdempotency(request({ 'idempotency-key': 'key-0001' }, { a: { c: 3, d: 2 }, b: 1 }));
    const other = readIdempotency(request({ 'idempotency-key': 'key-0001' }, { a: 1 }));
    expect(a.key).toBe('key-0001');
    expect(a.requestHash).toBe(b.requestHash);
    expect(a.requestHash).not.toBe(other.requestHash);
  });

  it.each([undefined, '', 'has space', 'x'.repeat(201), 'tab\there'])('refuses the key %j', (key) => {
    const headers = key === undefined ? {} : { 'idempotency-key': key };
    expect(() => readIdempotency(request(headers))).toThrow('Idempotency-Key required');
  });
});

describe('a write route', () => {
  const write = (headers: Record<string, string>) => ({
    method: 'POST' as const,
    url: '/v1/me/profile/username',
    headers,
    payload: { username: 'alice' },
  });

  it('is a 400 problem without the key and runs with it', async () => {
    const app = bareServer();
    serve(app, 'claimUsername', async () => undefined as never);
    await app.ready();
    const refused = await app.inject(write({}));
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('idempotency_key_required');
    expect((await app.inject(write({ 'idempotency-key': 'key-0001' }))).statusCode).toBeLessThan(300);
  });
});
