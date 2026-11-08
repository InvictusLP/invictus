import { createChainId } from '@invictus/core';
import { createLogger } from '@invictus/observability';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '../config.ts';
import type { EngineOptions } from './engine/index.ts';
import { buildRegistry, selectChains } from './engine/registry.ts';
import type { RunnerDeps } from './engine/runner.ts';
import { wallClock } from './engine/runtime/clock.ts';
import { loadEnv } from './env.ts';
import { startIndexer } from './indexer.ts';

const fake = vi.hoisted(() => ({
  deps: [] as RunnerDeps[],
  engine: undefined as EngineOptions | undefined,
  acquire: vi.fn(async () => true),
  query: vi.fn(async () => ({ rows: [{ chain_no: 1 }] })),
  ping: vi.fn(async () => 'PONG'),
  runs: [] as { resolve(): void; reject(error: Error): void }[],
}));
vi.mock('pg', () => ({
  default: {
    Pool: class {
      on() {}
      async end() {}
    },
  },
}));
vi.mock('kysely', async (original) => ({
  ...(await original<typeof import('kysely')>()),
  Kysely: class {},
  sql: () => ({ execute: fake.query }),
}));
vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
    disconnect() {}
    ping = fake.ping;
  },
}));
vi.mock('./settings.ts', async (original) => {
  const { settingDefaults } = await original<typeof import('./settings.ts')>();
  return {
    readSettingRows: vi.fn(),
    loadIndexerSettings: async () => ({ current: () => settingDefaults, stop() {} }),
  };
});
vi.mock('./engine/runtime/lease.ts', () => ({
  databaseLease: () => ({ acquire: fake.acquire, renew: vi.fn(), release: vi.fn() }),
}));
vi.mock('./engine/runner.ts', () => ({
  createRunner: (deps: RunnerDeps) => {
    fake.deps.push(deps);
    return () => new Promise<void>((resolve, reject) => fake.runs.push({ resolve, reject }));
  },
}));
vi.mock('./engine/index.ts', () => ({
  start: (options: EngineOptions) => {
    fake.engine = options;
    return { stop: async () => ({ drained: true, failures: [] }) };
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  fake.deps = [];
  fake.runs = [];
  fake.acquire.mockResolvedValue(true);
  fake.query.mockResolvedValue({ rows: [{ chain_no: 1 }] });
  fake.ping.mockResolvedValue('PONG');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(chains = ['eip155:4663']) {
  return startIndexer({
    env: loadEnv({
      INVICTUS_ENV: 'local',
      DATABASE_URL: 'postgres://localhost/test',
      CACHE_REDIS_URL: 'redis://localhost',
      RPC_ROBINHOOD_PRIMARY: 'http://localhost:18545',
      RPC_ETHEREUM_PRIMARY: 'http://localhost:18546',
    }),
    registry: selectChains(buildRegistry(config), chains),
    log: createLogger({ service: 'indexer', role: 'test', version: '0', env: 'local', level: 'silent' }),
    onEvent: vi.fn(),
  });
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing test fixture');
  return value;
}

function loaded(index = 0) {
  fake.deps[index]?.report({
    type: 'state',
    from: { kind: 'booting', feed: 'stale' },
    to: { kind: 'catching-up', feed: 'stale' },
  });
}

describe('indexer readiness', () => {
  it('waits for every chain to initialize, including after acquiring a standby lease', async () => {
    const running = await setup(['eip155:4663', 'eip155:1']);
    expect(await running.ready()).toBe(false);
    loaded();
    expect(await running.ready()).toBe(false);
    fake.acquire.mockResolvedValue(false);
    await fake.deps[1]?.lease.acquire(15_000);
    expect(await running.ready()).toBe(true);
    fake.acquire.mockResolvedValue(true);
    await fake.deps[1]?.lease.acquire(15_000);
    expect(await running.ready()).toBe(false);
    loaded(1);
    expect(await running.ready()).toBe(true);
    await running.stop();
  });

  it('clears startup on a crash and throughout a retry until startup succeeds', async () => {
    const running = await setup();
    const run = required(fake.engine).run(createChainId('eip155:4663'), new AbortController().signal);
    loaded();
    expect(await running.ready()).toBe(true);
    const failed = expect(run).rejects.toThrow('startup failed');
    required(fake.runs[0]).reject(new Error('startup failed'));
    await failed;
    expect(await running.ready()).toBe(false);
    const retry = required(fake.engine).run(createChainId('eip155:4663'), new AbortController().signal);
    expect(await running.ready()).toBe(false);
    loaded();
    expect(await running.ready()).toBe(true);
    required(fake.runs[1]).resolve();
    await retry;
    expect(await running.ready()).toBe(false);
    await running.stop();
  });

  it('keeps confirmed standby during pending retries and clears it on rejection', async () => {
    const running = await setup();
    const lease = required(fake.deps[0]).lease;
    fake.acquire.mockResolvedValueOnce(false);
    await lease.acquire(15_000);
    let finish: (acquired: boolean) => void = () => {};
    fake.acquire.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const retry = lease.acquire(15_000);
    expect(await running.ready()).toBe(true);
    finish(false);
    await expect(retry).resolves.toBe(false);
    expect(await running.ready()).toBe(true);
    const error = new Error('standby retry failed');
    fake.acquire.mockRejectedValueOnce(error);
    await expect(lease.acquire(15_000)).rejects.toBe(error);
    expect(await running.ready()).toBe(false);
    await running.stop();
  });

  it('expires standby readiness when an acquisition stalls and cancels settled waits', async () => {
    vi.useFakeTimers();
    vi.spyOn(wallClock, 'sleep').mockImplementation(
      (ms, signal) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        }),
    );
    const running = await setup();
    const lease = required(fake.deps[0]).lease;
    const stopMs = required(fake.deps[0]).settings.runtime().leaseStopMs;
    fake.acquire.mockResolvedValueOnce(false);
    await lease.acquire(15_000);
    await vi.advanceTimersByTimeAsync(stopMs);
    expect(await running.ready()).toBe(true);
    let finish: (acquired: boolean) => void = () => {};
    fake.acquire.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const retry = lease.acquire(15_000);
    await vi.advanceTimersByTimeAsync(stopMs - 1);
    expect(await running.ready()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await running.ready()).toBe(false);
    finish(false);
    await retry;
    expect(await running.ready()).toBe(true);
    await running.stop();
  });

  it('requires a confirmed standby response and preserves dependency and halt checks', async () => {
    const running = await setup();
    fake.acquire.mockRejectedValueOnce(new Error('lease unavailable'));
    await expect(required(fake.deps[0]).lease.acquire(15_000)).rejects.toThrow('lease unavailable');
    expect(await running.ready()).toBe(false);
    fake.acquire.mockResolvedValue(false);
    await required(fake.deps[0]).lease.acquire(15_000);
    expect(await running.ready()).toBe(true);
    fake.ping.mockRejectedValueOnce(new Error('redis unavailable'));
    await expect(running.ready()).rejects.toThrow('redis unavailable');
    fake.query.mockRejectedValueOnce(new Error('postgres unavailable'));
    await expect(running.ready()).rejects.toThrow('postgres unavailable');
    required(fake.engine).onHalt({ chain: 'eip155:4663', error: new Error('crash loop') });
    expect(await running.ready()).toBe(false);
    await running.stop();
  });
});
