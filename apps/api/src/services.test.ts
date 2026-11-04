import { beforeEach, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../tests/fakes/services.ts';
import type { Env } from './env.ts';
import { createServices } from './services.ts';

const stores = vi.hoisted(() => ({
  pool: { on: vi.fn(), end: vi.fn() },
  redis: { on: vi.fn(), quit: vi.fn(), disconnect: vi.fn() },
}));

vi.mock('pg', () => ({
  default: {
    Pool: class {
      on = stores.pool.on;
      end = stores.pool.end;
    },
  },
}));
vi.mock('ioredis', () => ({
  Redis: class {
    on = stores.redis.on;
    quit = stores.redis.quit;
    disconnect = stores.redis.disconnect;
  },
}));

const env = { DATABASE_URL: 'postgres://localhost/db', REDIS_URL: 'redis://localhost' } as Env;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('services shutdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stores.pool.end.mockResolvedValue(undefined);
    stores.redis.quit.mockResolvedValue('OK');
  });

  it('disconnects after quit fails and waits for the pool before propagating the error', async () => {
    const pool = deferred();
    const error = new Error('quit failed');
    stores.pool.end.mockReturnValue(pool.promise);
    stores.redis.quit.mockRejectedValue(error);
    let settled = false;
    const close = createServices(env, silentLog)
      .close()
      .finally(() => {
        settled = true;
      });
    const failure = expect(close).rejects.toBe(error);
    await vi.waitFor(() => expect(stores.redis.disconnect).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    pool.resolve();
    await failure;
  });

  it('waits for Redis after the pool fails and propagates that failure', async () => {
    const redis = deferred();
    const error = new Error('pool failed');
    stores.pool.end.mockRejectedValue(error);
    stores.redis.quit.mockReturnValue(redis.promise);
    let settled = false;
    const close = createServices(env, silentLog)
      .close()
      .finally(() => {
        settled = true;
      });
    const failure = expect(close).rejects.toBe(error);
    await Promise.resolve();
    expect(settled).toBe(false);
    redis.resolve();
    await failure;
    expect(stores.redis.disconnect).not.toHaveBeenCalled();
  });

  it('reports both failures when both stores fail to close', async () => {
    const poolError = new Error('pool failed');
    const redisError = new Error('quit failed');
    stores.pool.end.mockRejectedValue(poolError);
    stores.redis.quit.mockRejectedValue(redisError);
    await expect(createServices(env, silentLog).close()).rejects.toMatchObject({
      errors: [poolError, redisError],
    });
    expect(stores.redis.disconnect).toHaveBeenCalledOnce();
  });
});
