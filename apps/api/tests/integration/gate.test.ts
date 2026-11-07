import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createGate } from '../../src/http/gate.ts';
import { GATE } from '../../src/http/gate-script.ts';
import { spend } from '../fakes/gcra.ts';
import { serverBase } from '../fakes/services.ts';

let redis: Redis;
beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
  redis.defineCommand('rawGate', { numberOfKeys: 2, lua: GATE });
});
afterAll(() => redis.disconnect());

type Raw = (...args: string[]) => Promise<[string, number, string, number]>;
const raw = (...args: string[]) => (redis as unknown as { rawGate: Raw }).rawGate(...args);
const IDLE = 7 * 86_400_000;
const ABSOLUTE = 30 * 86_400_000;

// Anonymous spend at a given clock: KEYS the (absent) session and touch, then the ARGV of gate-script.ts.
const anon = (prefix: string, ip: string, cost: number, interval: number, tolerance: number, now: number) =>
  raw(
    's:none',
    't:none',
    '0',
    prefix,
    ip,
    String(cost),
    String(interval),
    String(tolerance),
    '1',
    '1',
    '1',
    '1',
    String(now),
  );

describe('gate script', () => {
  it('equals the model limiter on any sequence of spends', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ dt: fc.integer({ min: 0, max: 3000 }), cost: fc.integer({ min: 1, max: 12 }) }), {
          minLength: 1,
          maxLength: 30,
        }),
        fc.integer({ min: 100, max: 1000 }),
        fc.integer({ min: 1, max: 20 }),
        async (steps, interval, burst) => {
          const prefix = `${randomUUID()}:`;
          const tolerance = (burst - 1) * interval;
          const cell = { tat: 0 };
          let now = 1_000_000;
          for (const { dt, cost } of steps) {
            now += dt;
            const want = spend(cell, now, cost, interval, tolerance);
            const [state, retryAfterMs] = await anon(prefix, '203.0.113.1', cost, interval, tolerance, now);
            expect(state === 'anon').toBe(want.allowed);
            if (!want.allowed) {
              expect(state).toBe('limit');
              expect(retryAfterMs).toBe(Math.ceil(want.retryAfterMs));
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it('keeps one bucket per address', async () => {
    const prefix = `${randomUUID()}:`;
    const spendAll = (ip: string) => anon(prefix, ip, 1, 1000, 0, 5_000_000);
    expect((await spendAll('198.51.100.1'))[0]).toBe('anon');
    expect((await spendAll('198.51.100.1'))[0]).toBe('limit');
    expect((await spendAll('198.51.100.2'))[0]).toBe('anon');
  });
});

describe('gate', () => {
  const settings = () => serverBase.settings()['api.gate'];
  const gate = () => createGate(redis, `t${randomUUID()}`, settings);
  const request = (cookie?: string) =>
    ({ headers: {}, cookies: cookie ? { '__Host-invictus_session': cookie } : {}, ip: '203.0.113.9' }) as never;

  it('costs one Redis round trip', async () => {
    const check = gate();
    await check(request(), 1); // loads the script
    const sent = vi.spyOn(redis, 'sendCommand');
    await check(request(), 1);
    expect(sent).toHaveBeenCalledTimes(1);
    sent.mockRestore();
  });

  it('knows a live session, a missing one, a revoked one and an expired one', async () => {
    const env = `t${randomUUID()}`;
    const check = createGate(redis, env, settings);
    const { createHash } = await import('node:crypto');
    const key = (cookie: string) => `${env}:session:${createHash('sha256').update(cookie).digest('hex')}`;
    const now = Date.now();
    await redis.hset(key('live'), { principal: 'p1', created_ms: now, seen_ms: now });
    await redis.hset(key('revoked'), { revoked: '1' });
    await redis.hset(key('old'), { principal: 'p2', created_ms: now - ABSOLUTE - 1000, seen_ms: now });
    await redis.hset(key('idle'), { principal: 'p3', created_ms: now, seen_ms: now - IDLE - 1000 });
    expect(await check(request('live'), 1)).toEqual({ kind: 'session', principal: 'p1', touch: true });
    expect(await check(request('live'), 1)).toMatchObject({ kind: 'session', touch: false });
    expect(await check(request('unknown'), 1)).toMatchObject({ kind: 'anon' });
    await expect(check(request('revoked'), 1)).rejects.toMatchObject({ status: 401 });
    await expect(check(request('old'), 1)).rejects.toMatchObject({ status: 401 });
    await expect(check(request('idle'), 1)).rejects.toMatchObject({ status: 401 });
  });

  it('limits an address after its burst and tells how long to wait', async () => {
    const check = gate();
    for (let i = 0; i < settings().public.burst; i++) await check(request(), 1);
    await expect(check(request(), 1)).rejects.toMatchObject({ status: 429, extra: { retryAfterSeconds: 1 } });
  });
});
