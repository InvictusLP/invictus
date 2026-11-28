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

  describe('a signed-in caller', () => {
    const open = async (env: string, cookie: string, principal: string) => {
      const { createHash } = await import('node:crypto');
      const now = Date.now();
      await redis.hset(`${env}:session:${createHash('sha256').update(cookie).digest('hex')}`, {
        principal,
        created_ms: now,
        seen_ms: now,
      });
    };
    const from = (cookie: string, ip: string) =>
      ({ headers: {}, cookies: { '__Host-invictus_session': cookie }, ip }) as never;

    it('is limited by its account, not its address: a scraper pattern is throttled wherever it comes from', async () => {
      const env = `t${randomUUID()}`;
      const check = createGate(redis, env, settings);
      await open(env, 'scraper-1', 'account-a');
      await open(env, 'scraper-2', 'account-a');
      await open(env, 'bystander', 'account-b');
      // One account reading as fast as it can, from a new address and a second session each time, spends one bucket.
      for (let i = 0; i < settings().private.burst; i++)
        await check(from(i % 2 ? 'scraper-1' : 'scraper-2', `198.51.100.${i % 250}`), 1);
      await expect(check(from('scraper-1', '192.0.2.77'), 1)).rejects.toMatchObject({ status: 429 });
      await expect(check(from('scraper-2', '192.0.2.78'), 1)).rejects.toMatchObject({ status: 429 });
      // Another account, even from the throttled one's address, is untouched.
      expect(await check(from('bystander', '198.51.100.1'), 1)).toMatchObject({
        kind: 'session',
        principal: 'account-b',
      });
    });

    it('spends a write or an expensive operation at its own cost', async () => {
      const env = `t${randomUUID()}`;
      const check = createGate(redis, env, settings);
      await open(env, 'spender', 'account-c');
      const cost = Math.min(settings().private.burst, 10);
      await check(from('spender', '198.51.100.9'), cost);
      let spent = cost;
      while (spent + cost <= settings().private.burst) {
        await check(from('spender', '198.51.100.9'), cost);
        spent += cost;
      }
      await expect(check(from('spender', '198.51.100.9'), cost)).rejects.toMatchObject({ status: 429 });
    });
  });

  it('limits an address after its burst and tells how long to wait', async () => {
    const check = gate();
    for (let i = 0; i < settings().public.burst; i++) await check(request(), 1);
    await expect(check(request(), 1)).rejects.toMatchObject({ status: 429, extra: { retryAfterSeconds: 1 } });
  });
});
