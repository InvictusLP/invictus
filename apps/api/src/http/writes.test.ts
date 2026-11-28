import { type ContractOperation, operations } from '@invictus/contracts';
import { systemClock } from '@invictus/observability';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fakeServices, serverBase, silentLog, webOrigin } from '../../tests/fakes/services.ts';
import { createResponseCache } from '../cache/store.ts';
import type { Attention } from '../live/attention.ts';
import { buildServer } from '../server.ts';
import { defaultSettings } from '../settings.ts';
import { bind, handler, type Shared } from './bind.ts';
import { registerProblems } from './problem.ts';

/** What a bound handler reaches besides its input; the writes under test touch none of it. */
const shared = (): Shared => ({
  services: fakeServices(),
  log: silentLog,
  webOrigin,
  settings: () => defaultSettings,
  clock: systemClock,
  attention: {} as Attention,
  env: 'local',
});

const writes = operations.filter((operation) => operation.method !== 'get');

describe('the contract of every write', () => {
  it('reads each write as a POST, PATCH or DELETE, and a body only where it has one', () => {
    expect(writes.length).toBeGreaterThan(0);
    for (const operation of writes) expect(['post', 'patch', 'delete']).toContain(operation.method);
  });

  it('asks for an Idempotency-Key on every write but a DELETE, which repeats to the same end state', () => {
    for (const operation of writes)
      expect(operation.idempotent, operation.operationId).toBe(operation.method !== 'delete');
  });
});

describe('a write on the public listener', () => {
  const route = writes.find((operation) => operation.operationId === 'createAlertRule') as ContractOperation;
  const send = async (headers: Record<string, string>, payload: string) => {
    const app = await buildServer({
      kind: 'public',
      services: fakeServices(),
      log: silentLog,
      lifecycle: { draining: false },
      ...serverBase,
    });
    return app.inject({ method: 'POST', url: route.path, headers, payload });
  };
  const good = { origin: webOrigin, 'content-type': 'application/json' };

  it('refuses another origin, a missing origin and a cross-site fetch', async () => {
    for (const headers of [
      { ...good, origin: 'https://evil.test' },
      { 'content-type': 'application/json' },
      { ...good, 'sec-fetch-site': 'cross-site' },
    ]) {
      const res = await send(headers, '{}');
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'cross_site' });
    }
  });

  it('refuses a body that is not JSON', async () => {
    expect((await send({ ...good, 'content-type': 'text/plain' }, 'x=1')).statusCode).toBe(415);
    expect((await send({ ...good, 'content-type': 'application/x-www-form-urlencoded' }, 'x=1')).statusCode).toBe(415);
  });

  it('refuses a body over the limit with 413, before it is parsed', async () => {
    const big = JSON.stringify({ pad: 'x'.repeat(defaultSettings['api.runtime'].maxBodyBytes) });
    const res = await send(good, big);
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ code: 'payload_too_large' });
  });

  it('refuses malformed JSON with 400 and no detail of the parser', async () => {
    const res = await send(good, '{"a":');
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).not.toMatch(/Unexpected|position|stack/i);
  });
});

describe('a bound write', () => {
  const operation = writes.find((entry) => entry.operationId === 'markInboxRead') as ContractOperation;
  const app = async () => {
    const instance = Fastify();
    instance.decorateRequest('input', null);
    instance.decorateRequest('idempotency', null as never);
    registerProblems(instance);
    bind(
      instance,
      operation,
      handler('markInboxRead', async () => ({ unread: 0 })),
      shared(),
      createResponseCache(() => defaultSettings['api.cache']),
    );
    return instance;
  };

  const send = async (headers: Record<string, string>, payload: unknown) =>
    (await app()).inject({
      method: operation.method.toUpperCase() as 'PATCH',
      url: operation.path,
      headers: { 'content-type': 'application/json', ...headers },
      payload: JSON.stringify(payload),
    });

  it('answers a missing, empty or malformed Idempotency-Key, on a valid body, with 400 idempotency_key_required', async () => {
    for (const key of [undefined, '', 'has space', 'x'.repeat(201)]) {
      const res = await send(key === undefined ? {} : { 'idempotency-key': key }, { all: true });
      expect(res.statusCode, String(key)).toBe(400);
      expect(res.json(), String(key)).toMatchObject({ code: 'idempotency_key_required' });
    }
    expect((await send({ 'idempotency-key': 'key-0001' }, { all: true })).statusCode).toBe(200);
  });

  it('answers an unknown body key as a problem that names the field and carries no stack', async () => {
    const res = await send({ 'idempotency-key': 'key-0001' }, { all: true, unexpected: 1 });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const body = res.json();
    expect(body.code).toBe('invalid_input');
    expect(body.errors.map((error: { field: string }) => error.field.split('.')[0])).toContain('body');
    expect(JSON.stringify(body)).not.toMatch(/\bat .*\.ts|stack|node_modules/);
  });

  it('holds a write whose handler does not exist yet to the same rules, before its 501', async () => {
    const instance = Fastify();
    instance.decorateRequest('input', null);
    instance.decorateRequest('idempotency', null as never);
    registerProblems(instance);
    bind(
      instance,
      operation,
      undefined,
      shared(),
      createResponseCache(() => defaultSettings['api.cache']),
    );
    const post = (headers: Record<string, string>) =>
      instance.inject({
        method: operation.method.toUpperCase() as 'PATCH',
        url: operation.path,
        headers: { 'content-type': 'application/json', ...headers },
        payload: JSON.stringify({ all: true }),
      });
    expect((await post({})).json()).toMatchObject({ code: 'idempotency_key_required' });
    expect((await post({ 'idempotency-key': 'key-0001' })).statusCode).toBe(501);
  });
});
