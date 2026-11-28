import { randomUUID } from 'node:crypto';
import {
  createTransport,
  defaultTransportSettings,
  endpointsFromEnv,
  evmChains,
  multicall,
  readTokenMetadata,
  type Transport,
} from '@invictus/chains';
import { EnvError } from '@invictus/config';
import { livePort } from '@invictus/data';
import { type DB, readEnabledChains } from '@invictus/db';
import { createLogger, serveProbes, systemClock } from '@invictus/observability';
import { codexBars, guardedFetch, SECURITY_PROVIDERS } from '@invictus/providers';
import { Redis } from 'ioredis';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import pkg from '../package.json' with { type: 'json' };
import { createBudget } from './budget/guard.ts';
import { chainLogs } from './chain-logs.ts';
import { chainReads } from './chain-read.ts';
import { loadEnv } from './env.ts';
import { ensureEpoch } from './epoch.ts';
import { createAlertAccount } from './jobs/alert-account.ts';
import { createAlertDigest } from './jobs/alert-digest.ts';
import { createAlertRange } from './jobs/alert-range.ts';
import { createCandleRepair } from './jobs/candle-repair/index.ts';
import { createEnrich } from './jobs/enrich/job.ts';
import { createFx } from './jobs/fx.ts';
import { createIdempotencyPurge } from './jobs/idempotency-purge.ts';
import { createPoolHistory } from './jobs/pool-history/index.ts';
import { createPositionValuation } from './jobs/position-valuation.ts';
import { createSanctions } from './jobs/sanctions.ts';
import { createWalletBackfill } from './jobs/wallet-backfill/index.ts';
import { managerSources } from './jobs/wallet-backfill/sources.ts';
import { createAntiEntropy } from './loops/anti-entropy/job.ts';
import { createAttentionTrim } from './loops/attention-trim/job.ts';
import { createDiscover } from './loops/discover/job.ts';
import { createPoolFee } from './loops/pool-fee/job.ts';
import { feeMember, feeOf } from './loops/pool-fee/solidly.ts';
import { createProviderRefresh } from './loops/provider-refresh/job.ts';
import { createRefresh } from './loops/refresh/job.ts';
import { createTokenMetadata } from './loops/token-metadata/job.ts';
import { createWarmUp } from './loops/warm-up/job.ts';
import { createOutbox } from './outbox/dispatcher.ts';
import { createQueues, type Handlers } from './queues.ts';
import { loadWorkerSettings, readSettingRows } from './settings.ts';
import { shutdownTelemetry } from './telemetry.ts';

const SETTINGS_REFRESH_MS = 30_000;
/** Spend counters outlive the month they count in, so a late read still sees them. */
const BUDGET_KEY_TTL_S = 40 * 86_400;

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

  // The loops that keep live figures need the cache Redis; a process without those roles neither requires nor opens it.
  const scheduled: (() => Promise<void>)[] = [];
  if (env.WORKER_ROLES.includes('fx')) {
    const fx = createFx({
      db,
      queues,
      fetchDeps: { fetch: guardedFetch, now: () => Math.floor(systemClock.now() / 1000) },
      settings: () => settings.current()['worker.fx'],
      onReport: (report) => {
        if (report.missing.length > 0) log.warn(report, 'fiat rates missing for some currencies');
      },
    });
    handlers.fx = fx.handler;
    scheduled.push(fx.schedule);
  }
  if (env.WORKER_ROLES.includes('enrich'))
    handlers.enrich = createEnrich({
      db,
      fetchDeps: { fetch: guardedFetch, now: () => Math.floor(systemClock.now() / 1000) },
      onReport: (report) => log.info(report, 'token enriched'),
    }).handler;
  // One transport per chain the process has an endpoint for; it opens no connection until a call is made.
  const endpointUrls = Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value] as const] : [])),
  );
  const transports = new Map<string, Transport>(
    evmChains
      .map((spec) => ({ spec, endpoints: endpointsFromEnv(spec, endpointUrls) }))
      .filter(({ endpoints }) => endpoints.length > 0)
      .map(
        ({ spec, endpoints }) =>
          [
            spec.id,
            createTransport({
              spec,
              endpoints,
              settings: defaultTransportSettings,
              clock: systemClock,
              fetch,
              log: { warn: (fields, message) => log.warn(fields, message) },
            }),
          ] as const,
      ),
  );
  if (env.WORKER_ROLES.includes('token-metadata')) {
    const tokenMetadata = createTokenMetadata({
      db,
      queues,
      readers: new Map(
        [...transports].map(([chain, transport]) => [
          chain,
          (addresses) =>
            readTokenMetadata(transport, 'live', addresses, settings.current()['worker.refresh'].multicall),
        ]),
      ),
      settings: () => settings.current()['worker.token_metadata'],
      onReport: (report) => log.info(report, 'token metadata read'),
    });
    handlers['token-metadata'] = tokenMetadata.handler;
    scheduled.push(tokenMetadata.schedule);
  }
  if (env.WORKER_ROLES.includes('pool-fee')) {
    const poolFee = createPoolFee({
      db,
      queues,
      readers: new Map(
        [...transports].map(([chain, transport]) => [
          chain,
          async (targets) => {
            const answers = await multicall(
              transport,
              'live',
              targets.map(feeMember),
              settings.current()['worker.refresh'].multicall,
              undefined,
            );
            return targets.map((_, i) => feeOf(answers[i]));
          },
        ]),
      ),
      settings: () => settings.current()['worker.pool_fee'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'pool fees read'),
    });
    handlers['pool-fee'] = poolFee.handler;
    scheduled.push(poolFee.schedule);
  }
  if (env.WORKER_ROLES.includes('wallet-backfill'))
    handlers['wallet-backfill'] = createWalletBackfill({
      db,
      sources: () => managerSources({ db, transports, settings: () => settings.current()['worker.wallet_backfill'] }),
      onReport: (report) => log.info(report, 'wallet history filled'),
    }).handler;
  if (env.WORKER_ROLES.includes('candle-repair'))
    handlers['candle-repair'] = createCandleRepair({
      db,
      settings: () => settings.current()['worker.candle_repair'],
      now: () => Math.floor(systemClock.now() / 1000),
      onReport: (report) => log.info(report, 'candles repaired'),
    }).handler;
  if (env.WORKER_ROLES.includes('sanctions')) {
    const sanctions = createSanctions({
      db,
      queues,
      fetchDeps: { fetch: guardedFetch },
      settings: () => settings.current()['worker.sanctions'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'sanctions list refreshed'),
    });
    handlers.sanctions = sanctions.handler;
    scheduled.push(sanctions.schedule);
  }
  if (env.WORKER_ROLES.includes('idempotency-purge')) {
    const purge = createIdempotencyPurge({
      db,
      queues,
      settings: () => settings.current()['worker.idempotency_purge'],
      now: systemClock.now,
      onReport: (purged) => {
        if (purged > 0) log.info({ purged }, 'expired idempotency keys deleted');
      },
    });
    handlers['idempotency-purge'] = purge.handler;
    scheduled.push(purge.schedule);
  }
  if (env.WORKER_ROLES.includes('position-valuation')) {
    const valuation = createPositionValuation({
      db,
      queues,
      settings: () => settings.current()['worker.position_valuation'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'open holdings valued'),
    });
    handlers['position-valuation'] = valuation.handler;
    scheduled.push(valuation.schedule);
  }
  if (env.WORKER_ROLES.includes('alert-range')) {
    const range = createAlertRange({
      db,
      queues,
      settings: () => settings.current()['worker.alert_range'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'range alerts evaluated'),
    });
    handlers['alert-range'] = range.handler;
    scheduled.push(range.schedule);
  }
  if (env.WORKER_ROLES.includes('alert-account')) {
    const login = createAlertAccount({
      db,
      queues,
      settings: () => settings.current()['worker.alert_account'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'account alerts evaluated'),
    });
    handlers['alert-account'] = login.handler;
    scheduled.push(login.schedule);
  }
  if (env.WORKER_ROLES.includes('alert-digest')) {
    const digest = createAlertDigest({
      db,
      queues,
      settings: () => settings.current()['worker.alert_digest'],
      now: systemClock.now,
      onReport: (report) => log.info(report, 'alert digests made'),
    });
    handlers['alert-digest'] = digest.handler;
    scheduled.push(digest.schedule);
  }
  let cache: Redis | undefined;
  const needsCache = [
    'refresh',
    'anti-entropy',
    'provider-refresh',
    'pool-history',
    'attention-trim',
    'discover',
    'warm-up',
  ] as const;
  if (needsCache.some((role) => env.WORKER_ROLES.includes(role))) {
    if (!env.CACHE_REDIS_URL)
      throw new EnvError(
        ['CACHE_REDIS_URL'],
        'CACHE_REDIS_URL is required by the refresh, anti-entropy, provider-refresh, pool-history, attention-trim, discover and warm-up roles',
      );
    const connection = new Redis(env.CACHE_REDIS_URL);
    cache = connection;
    const budget = createBudget({
      env: env.INVICTUS_ENV,
      now: systemClock.now,
      limits: (provider) => settings.current()['worker.provider_budget'][provider],
      counters: {
        compareAndAdd: async (keys, expected, amount) =>
          Number(
            await connection.eval(
              `
          for i, key in ipairs(KEYS) do
            if tonumber(redis.call('GET', key) or '0') ~= tonumber(ARGV[i]) then return 0 end
          end
          redis.call('INCRBYFLOAT', KEYS[#KEYS], ARGV[#KEYS + 1])
          redis.call('EXPIRE', KEYS[#KEYS], ARGV[#KEYS + 2])
          return 1
        `,
              keys.length,
              ...keys,
              ...expected,
              amount,
              BUDGET_KEY_TTL_S,
            ),
          ) === 1,
        add: async (key, amount) => {
          await connection.incrbyfloat(key, amount);
          await connection.expire(key, BUDGET_KEY_TTL_S);
        },
        read: async (keys) => (await connection.mget([...keys])).map((value) => Number(value ?? 0)),
      },
    });
    if (env.WORKER_ROLES.includes('pool-history')) {
      const fetchDeps = { fetch: guardedFetch, now: () => Math.floor(systemClock.now() / 1000) };
      const codexKey = env.CODEX_API_KEY;
      handlers['pool-history'] = createPoolHistory({
        db,
        chain: (chain) => {
          const transport = transports.get(chain);
          return transport && chainLogs(transport, () => settings.current()['worker.pool_history'].header_concurrency);
        },
        settings: () => settings.current()['worker.pool_history'],
        provider: codexKey
          ? {
              bars: (pool) => (window) => codexBars(fetchDeps, codexKey, { ...pool, ...window }),
              budget: {
                reserve: (cost) => budget.reserve('codex', cost),
              },
            }
          : undefined,
        now: () => Math.floor(systemClock.now() / 1000),
        onReport: (report) => log.info(report, 'pool history filled'),
      }).handler;
    }
    if (env.WORKER_ROLES.includes('provider-refresh')) {
      const providerRefresh = createProviderRefresh({
        db,
        queues,
        budget,
        fetchDeps: { fetch: guardedFetch, now: () => Math.floor(systemClock.now() / 1000) },
        providers: SECURITY_PROVIDERS,
        settings: () => settings.current()['worker.provider_refresh'],
        lease: () => settings.current()['worker.lease'],
        holder: randomUUID(),
        now: systemClock.now,
        onReport: (provider, report) => {
          if (report.stopped) log.warn({ provider, ...report }, 'provider refresh stopped early');
        },
        onPoolReport: (report) => {
          if (report.stopped) log.warn(report, 'pool lock refresh stopped early');
        },
        onError,
      });
      handlers['provider-refresh'] = providerRefresh.handler;
      scheduled.push(providerRefresh.schedule);
    }
    const reads = new Map(
      [...transports].map(([chain, transport]) => [
        chain,
        chainReads(transport, () => settings.current()['worker.refresh'].multicall),
      ]),
    );
    const live = livePort(connection);
    const refresh = createRefresh({
      db,
      live,
      env: env.INVICTUS_ENV,
      queues,
      readers: new Map([...reads].map(([chain, read]) => [chain, read.head] as const)),
      settings: () => settings.current()['worker.refresh'],
      lease: () => settings.current()['worker.lease'],
      holder: randomUUID(),
      now: systemClock.now,
      onReport: (chain, report) => {
        if (report.overdue > 0 || report.gaveUp > 0) log.warn({ chain, ...report }, 'refresh fell behind');
      },
      onError,
    });
    if (env.WORKER_ROLES.includes('refresh')) handlers.refresh = refresh.handler;
    if (env.WORKER_ROLES.includes('refresh')) scheduled.push(refresh.schedule);
    // Discover lists are per enabled chain as the database holds them, whether or not this process has an RPC endpoint
    // for the chain: the job reads no chain.
    const discoverChains = env.WORKER_ROLES.includes('discover')
      ? (
          await sql<{ caip2: string }>`SELECT caip2 FROM network.chains WHERE enabled ORDER BY chain_no`.execute(db)
        ).rows.map((row) => row.caip2)
      : [];
    const discover = createDiscover({
      db,
      live,
      env: env.INVICTUS_ENV,
      queues,
      chains: discoverChains,
      settings: () => settings.current()['worker.discover'],
      now: systemClock.now,
      onReport: (chain, report) => log.debug({ chain, ...report }, 'discover lists rebuilt'),
    });
    if (env.WORKER_ROLES.includes('discover')) handlers.discover = discover.handler;
    if (env.WORKER_ROLES.includes('discover')) scheduled.push(discover.schedule);
    const warmUp = createWarmUp({
      db,
      live,
      env: env.INVICTUS_ENV,
      queues,
      settings: () => settings.current()['worker.warm_up'],
      onReport: (report) => log.info(report, 'warm keys refilled from Postgres'),
    });
    if (env.WORKER_ROLES.includes('warm-up')) handlers['warm-up'] = warmUp.handler;
    if (env.WORKER_ROLES.includes('warm-up')) scheduled.push(warmUp.schedule);
    const antiEntropy = createAntiEntropy({
      db,
      live,
      env: env.INVICTUS_ENV,
      queues,
      reads,
      settings: () => settings.current()['worker.anti_entropy'],
      lease: () => settings.current()['worker.lease'],
      holder: randomUUID(),
      now: systemClock.now,
      onReport: (chain, level, report) => {
        const mismatched = Object.values(report.protocols).reduce((sum, p) => sum + p.mismatched, 0);
        if (mismatched > 0 || report.unreadable > 0 || report.skipped)
          log.warn({ chain, level, ...report }, 'anti-entropy found differences');
      },
      onError,
    });
    if (env.WORKER_ROLES.includes('anti-entropy')) handlers['anti-entropy'] = antiEntropy.handler;
    if (env.WORKER_ROLES.includes('anti-entropy')) scheduled.push(antiEntropy.schedule);
    const attentionTrim = createAttentionTrim({
      db,
      live,
      env: env.INVICTUS_ENV,
      queues,
      chains: () => readEnabledChains(db),
      settings: () => settings.current()['worker.attention_trim'],
      now: systemClock.now,
      onReport: (chain, report) => {
        if (report.enqueued > 0) log.info({ chain, ...report }, 'pool history requested for attended pools');
      },
    });
    if (env.WORKER_ROLES.includes('attention-trim')) handlers['attention-trim'] = attentionTrim.handler;
    if (env.WORKER_ROLES.includes('attention-trim')) scheduled.push(attentionTrim.schedule);
  }

  // Alive from the start, ready once the epoch is checked and the schedules are set, while Postgres, the queue Redis and,
  // where roles use it, the cache Redis answer.
  const lifecycle = { draining: false };
  let started = false;
  const probes = await serveProbes({
    host: env.HEALTH_HOST,
    port: env.HEALTH_PORT,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
    lifecycle,
    ready: async () => {
      await Promise.all([sql`SELECT 1`.execute(db), redis.ping(), cache?.ping()]);
      return started;
    },
  });
  const epoch = await ensureEpoch({ db, redis, prefix, rebuild: outbox.rebuild });
  log.info({ epoch }, 'queue epoch checked');
  queues.start(env.WORKER_ROLES, handlers);
  if (env.WORKER_ROLES.includes('outbox-dispatch')) await outbox.schedule();
  for (const schedule of scheduled) await schedule();
  started = true;

  const stop = async () => {
    lifecycle.draining = true;
    settings.stop();
    await queues.close();
    redis.disconnect();
    cache?.disconnect();
    await db.destroy();
    await probes.close();
    await shutdownTelemetry();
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
