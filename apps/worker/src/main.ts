import { randomUUID } from 'node:crypto';
import { createTransport, defaultTransportSettings, endpointsFromEnv, evmChains } from '@invictus/chains';
import { EnvError } from '@invictus/config';
import type { DB } from '@invictus/db';
import { createLogger, systemClock } from '@invictus/observability';
import { Redis } from 'ioredis';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import pkg from '../package.json' with { type: 'json' };
import { loadEnv } from './env.ts';
import { ensureEpoch } from './epoch.ts';
import { createRefresh, pinnedReader } from './loops/refresh/job.ts';
import { createOutbox } from './outbox/dispatcher.ts';
import { createQueues, type Handlers } from './queues.ts';
import { loadWorkerSettings, readSettingRows } from './settings.ts';

const SETTINGS_REFRESH_MS = 30_000;

async function main(): Promise<void> {
  const env = loadEnv();
  const log = createLogger({
    service: 'worker',
    role: env.WORKER_ROLES.join(','),
    version: pkg.version,
    env: env.INVICTUS_ENV,
    secrets: [env.DATABASE_URL, env.QUEUE_REDIS_URL],
  });
  const onError = (error: unknown, context = 'worker') => log.error({ err: error, context }, 'failed');
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
  pool.on('error', (error) => onError(error, 'postgres pool'));
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  const reported = new Set<string>();
  const settings = await loadWorkerSettings({
    read: readSettingRows(db),
    onInvalid: (key) => {
      if (!reported.has(key)) log.info({ key }, 'setting missing or invalid, default used');
      reported.add(key);
    },
    onError: (error) => onError(error, 'settings'),
    refreshMs: SETTINGS_REFRESH_MS,
  });
  const prefix = `${env.INVICTUS_ENV}:queue`;
  const queues = createQueues({
    url: env.QUEUE_REDIS_URL,
    prefix,
    retention: () => settings.current()['worker.queue_retention'],
    onError,
  });
  const redis = new Redis(env.QUEUE_REDIS_URL);
  // Each job kind adds, with its module, the handler that runs it and how it is enqueued again after a lost queue.
  const outbox = createOutbox(db, queues, () => settings.current()['worker.outbox']);
  const handlers: Handlers = { 'outbox-dispatch': outbox.handler };

  // Loops that keep live figures need the cache Redis; a process without those roles neither requires nor opens it.
  const scheduled: (() => Promise<void>)[] = [];
  let cache: Redis | undefined;
  if (env.WORKER_ROLES.includes('refresh')) {
    if (!env.CACHE_REDIS_URL)
      throw new EnvError(['CACHE_REDIS_URL'], 'CACHE_REDIS_URL is required by the refresh role');
    const connection = new Redis(env.CACHE_REDIS_URL);
    cache = connection;
    const endpointUrls = Object.fromEntries(
      Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value] as const] : [])),
    );
    const readers = new Map(
      evmChains
        .map((spec) => ({ spec, endpoints: endpointsFromEnv(spec, endpointUrls) }))
        .filter(({ endpoints }) => endpoints.length > 0)
        .map(
          ({ spec, endpoints }) =>
            [
              spec.id,
              pinnedReader(
                createTransport({
                  spec,
                  endpoints,
                  settings: defaultTransportSettings,
                  clock: systemClock,
                  fetch,
                  log: { warn: (fields, message) => log.warn(fields, message) },
                }),
                () => settings.current()['worker.refresh'].multicall,
              ),
            ] as const,
        ),
    );
    const refresh = createRefresh({
      db,
      live: {
        run: (script, keys, args) => connection.eval(script, keys.length, ...keys, ...args),
        command: (words) => connection.call(words[0] as string, ...(words.slice(1) as string[])),
      },
      env: env.INVICTUS_ENV,
      queues,
      readers,
      settings: () => settings.current()['worker.refresh'],
      lease: () => settings.current()['worker.lease'],
      holder: randomUUID(),
      now: systemClock.now,
      onReport: (chain, report) => {
        if (report.overdue > 0 || report.gaveUp > 0) log.warn({ chain, ...report }, 'refresh fell behind');
      },
      onError,
    });
    handlers.refresh = refresh.handler;
    scheduled.push(refresh.schedule);
  }

  const epoch = await ensureEpoch({ db, redis, prefix, rebuild: outbox.rebuild });
  log.info({ epoch }, 'queue epoch checked');
  queues.start(env.WORKER_ROLES, handlers);
  if (env.WORKER_ROLES.includes('outbox-dispatch')) await outbox.schedule();
  for (const schedule of scheduled) await schedule();

  const stop = async () => {
    settings.stop();
    await queues.close();
    redis.disconnect();
    cache?.disconnect();
    await db.destroy();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(
      signal,
      () =>
        void stop()
          .catch(onError)
          .finally(() => process.exit(0)),
    );
}

try {
  await main();
} catch (error) {
  // A bad configuration stops the process at start with its reason, not a stack.
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
