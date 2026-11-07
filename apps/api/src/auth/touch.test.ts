import type { FastifyInstance, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { sessionHashOf } from '../http/gate.ts';
import type { Db } from './db.ts';
import { registerTouch } from './touch.ts';

function setup() {
  let hook: (request: FastifyRequest) => Promise<void> = async () => {};
  let refused = true;
  let revoked = false;
  let committed = false;
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('AS refused')) return { rows: [{ refused }] };
    if (sql.includes('SET revoked_at')) revoked = true;
    if (sql.startsWith('SELECT encode')) return { rows: revoked ? [{ hash: 'ended' }] : [] };
    return { rows: [] };
  });
  const db: Db = vi.fn(async (_principal, run) => {
    const result = await run({ query } as never);
    committed = true;
    return result;
  });
  const exec = vi.fn(async () => {
    expect(committed).toBe(true);
    return [[null, 1]];
  });
  const pipeline = { hset: vi.fn().mockReturnThis(), pexpire: vi.fn().mockReturnThis(), publish: vi.fn(), exec };
  const redis = { eval: vi.fn(), del: vi.fn(), multi: vi.fn(() => pipeline) };
  const request = {
    caller: { kind: 'session', principal: 'principal', touch: true },
    cookies: { '__Host-invictus_session': 'cookie' },
    log: { error: vi.fn() },
  } as unknown as FastifyRequest;
  registerTouch(
    {
      addHook: (_name: string, fn: typeof hook) => {
        hook = fn;
      },
    } as FastifyInstance,
    {
      redis: redis as never,
      env: 'local',
      db,
      now: () => 100,
      tombstoneMs: () => 1000,
    },
  );
  return {
    run: () => hook(request),
    db,
    redis,
    exec,
    pipeline,
    query,
    request,
    allow: () => {
      refused = false;
    },
  };
}

describe('session touch', () => {
  it('keeps the mark after a successful allowed check', async () => {
    const test = setup();
    test.allow();
    await test.run();
    expect(test.redis.del).not.toHaveBeenCalled();
    expect(test.redis.multi).not.toHaveBeenCalled();
  });

  it('clears the mark after a database failure and checks again on retry', async () => {
    const test = setup();
    test.query.mockRejectedValueOnce(new Error('database unavailable'));
    await test.run();
    expect(test.redis.del).toHaveBeenCalledWith(`local:touch:${sessionHashOf(test.request)}`);
    expect(test.redis.multi).not.toHaveBeenCalled();
    await test.run();
    expect(test.db).toHaveBeenCalledTimes(2);
    expect(test.exec).toHaveBeenCalledOnce();
  });

  it('does not publish when the transaction fails to commit', async () => {
    const test = setup();
    vi.mocked(test.db).mockImplementationOnce(async (_principal, run) => {
      await run({ query: test.query } as never);
      throw new Error('commit failed');
    });
    await test.run();
    expect(test.redis.multi).not.toHaveBeenCalled();
    expect(test.redis.del).toHaveBeenCalledOnce();
  });

  it('commits before publication and retries committed hashes even after the account is allowed again', async () => {
    const test = setup();
    test.exec.mockRejectedValueOnce(new Error('cache unavailable'));
    await test.run();
    expect(test.redis.del).toHaveBeenCalledOnce();
    test.allow();
    await test.run();
    expect(test.exec).toHaveBeenCalledTimes(2);
    expect(test.pipeline.hset).toHaveBeenNthCalledWith(2, 'local:session:ended', 'revoked', '1');
    expect(test.request.log.error).toHaveBeenCalledOnce();
  });

  it('treats Redis command errors as a failed revocation', async () => {
    const test = setup();
    test.exec.mockResolvedValueOnce([[new Error('command failed'), 0]] as never);
    await test.run();
    expect(test.redis.del).toHaveBeenCalledOnce();
    expect(test.request.log.error).toHaveBeenCalledOnce();
  });
});
