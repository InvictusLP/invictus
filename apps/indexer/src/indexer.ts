import { randomUUID } from 'node:crypto';
import {
  createHeaderRing,
  createTransport,
  defaultTransportSettings,
  endpointsFromEnv,
  evmChains,
  multicall,
  solanaChain,
} from '@invictus/chains';
import { EnvError } from '@invictus/config';
import { livePort } from '@invictus/data';
import type { DB } from '@invictus/db';
import type { createLogger } from '@invictus/observability';
import { Redis } from 'ioredis';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { independentTransport } from './audit.ts';
import { createSolanaChain } from './chains/solana/chain.ts';
import type { SolanaEvent } from './chains/solana/runner.ts';
import { auditReads } from './engine/follow/evm/audit-reads.ts';
import { chainReads } from './engine/follow/evm/reads.ts';
import { type Engine, start } from './engine/index.ts';
import { seedSnapshot } from './engine/indexing/batch.ts';
import { topicsOf } from './engine/indexing/topics.ts';
import type { Registry } from './engine/registry.ts';
import { createRunner, type RunnerEvent } from './engine/runner.ts';
import { wallClock } from './engine/runtime/clock.ts';
import { databaseLease } from './engine/runtime/lease.ts';
import type { Runner } from './engine/runtime/supervisor.ts';
import { candidatesOf } from './engine/sources/candidates.ts';
import { createRejected } from './engine/sources/rejected.ts';
import { createSnapshot } from './engine/sources/snapshot.ts';
import { createSources } from './engine/sources/verify.ts';
import type { loadEnv } from './env.ts';
import { loadIndexerSettings, readSettingRows } from './settings.ts';

const SETTINGS_REFRESH_MS = 30_000;

export type Running = Readonly<{
  engine: Engine;
  db: Kysely<DB>;
  /** True once every chain has started or is on lease standby, while stores answer and no chain has halted. */
  ready(): Promise<boolean>;
  /** Stops every chain, then closes Postgres and Redis. */
  stop(): Promise<{ drained: boolean }>;
}>;

/**
 * Builds the dependencies of every chain of the registry from the environment and starts one supervised runner for
 * each. `onEvent` receives what a running chain reports; the caller decides what to log or count.
 */
export async function startIndexer(options: {
  env: ReturnType<typeof loadEnv>;
  registry: Registry;
  log: ReturnType<typeof createLogger>;
  onEvent: (chain: string, event: RunnerEvent) => void;
  /** Follow Solana as well (its chain id was named in `INDEXER_CHAINS`). */
  solana?: { onEvent: (event: SolanaEvent) => void };
}): Promise<Running> {
  const { env, registry, log, onEvent } = options;
  const solana = options.solana;
  if (env.DATABASE_URL === undefined || env.CACHE_REDIS_URL === undefined)
    throw new EnvError(['DATABASE_URL', 'CACHE_REDIS_URL'], 'the indexer needs DATABASE_URL and CACHE_REDIS_URL');
  const onError = (error: unknown, context = 'indexer') => log.error({ err: error, context }, 'failed');
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
  pool.on('error', (error) => onError(error, 'postgres pool'));
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  const redis = new Redis(env.CACHE_REDIS_URL);
  redis.on('error', (error) => onError(error, 'redis'));
  let settings: Awaited<ReturnType<typeof loadIndexerSettings>> | undefined;
  const current = () => (settings as NonNullable<typeof settings>).current();
  const runners = new Map<string, Runner>();
  const halted = new Set<string>();
  const started = new Set<string>();
  // A failure while the chains are being set up must not leave the pool, Redis or the settings timer running.
  const undo = async () => {
    settings?.stop();
    redis.disconnect();
    await pool.end();
  };
  try {
    const reported = new Set<string>();
    settings = await loadIndexerSettings({
      read: readSettingRows(db),
      onInvalid: (key) => {
        if (!reported.has(key)) log.info({ key }, 'setting missing or invalid, default used');
        reported.add(key);
      },
      onError: (error) => onError(error, 'settings'),
      refreshMs: SETTINGS_REFRESH_MS,
    });
    const live = livePort(redis);
    const urls = Object.fromEntries(
      Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value] as const] : [])),
    );
    const holder = randomUUID();

    for (const module of registry.chains) {
      const spec = evmChains.find((candidate) => candidate.id === module.id);
      if (spec === undefined) throw new Error(`${module.id} is not an EVM chain this repository reads`);
      const endpoints = endpointsFromEnv(spec, urls);
      if (endpoints.length === 0) throw new EnvError([], `no RPC endpoint is configured for ${module.id}`);
      const found = await sql<{
        chain_no: number;
      }>`SELECT chain_no FROM network.chains WHERE caip2 = ${module.id}`.execute(db);
      const chainNo = found.rows[0]?.chain_no;
      if (chainNo === undefined) throw new Error(`${module.id} is not in network.chains`);

      const engine = current()['indexer.engine'];
      const transport = createTransport({
        spec,
        endpoints,
        settings: defaultTransportSettings,
        clock: { now: wallClock.now },
        fetch,
        log: { warn: (fields, message) => log.warn(fields, message) },
      });
      const auditTransport = independentTransport({
        spec,
        endpoints,
        url: urls[`AUDIT_RPC_${spec.slug}`],
        clock: { now: wallClock.now },
        fetch,
        log: { warn: (fields, message) => log.warn(fields, message) },
      });
      const ring = createHeaderRing(engine.ringSize);
      const pairs = registry.pairsOf(module.id);
      const snapshot = createSnapshot();
      seedSnapshot(pairs, snapshot);
      const rejected = createRejected({ cap: engine.rejectedCap, ttlMs: engine.rejectedTtlMs });
      const sources = createSources({
        snapshot,
        rejected,
        candidates: candidatesOf(pairs, (members) =>
          multicall(transport, 'live', members, current()['indexer.engine'].multicall),
        ),
        batch: engine.verifyBatch,
        concurrency: engine.verifyConcurrency,
        queue: engine.verifyQueue,
        now: wallClock.now,
      });
      const lease = databaseLease(db, { kind: 'indexer', scope: spec.slug.toLowerCase(), holder });
      runners.set(
        module.id,
        createRunner({
          chainNo,
          module,
          pairs,
          db,
          lease: {
            ...lease,
            acquire: async (ttlMs) => {
              const waiting = new AbortController();
              // Keep confirmed standby through ordinary retries, but stop trusting a stalled acquisition.
              const expired = wallClock.sleep(current()['indexer.runtime'].leaseStopMs, waiting.signal).then(() => {
                if (!waiting.signal.aborted) started.delete(module.id);
              });
              try {
                const acquired = await lease.acquire(ttlMs);
                if (acquired) started.delete(module.id);
                else started.add(module.id);
                return acquired;
              } catch (error) {
                started.delete(module.id);
                throw error;
              } finally {
                waiting.abort();
                await expired;
              }
            },
          },
          read: (members) => multicall(transport, 'live', members, current()['indexer.engine'].multicall),
          reads: chainReads(transport, ring),
          ring,
          ringSize: engine.ringSize,
          snapshot,
          sources,
          rejected: { size: rejected.size, capacity: engine.rejectedCap },
          live,
          env: env.INVICTUS_ENV,
          audit: auditReads(auditTransport, topicsOf(pairs, 'Swap'), () => current()['indexer.audit']),
          settings: {
            runtime: () => current()['indexer.runtime'],
            follow: () => current()['indexer.follow'],
            audit: () => current()['indexer.audit'],
            publishConcurrency: () => current()['indexer.engine'].publishConcurrency,
            swapStream: () => ({
              length: current()['indexer.engine'].swapStreamLength,
              ttlSeconds: current()['indexer.engine'].swapStreamTtlSeconds,
            }),
            directoryRefreshMs: () => current()['indexer.engine'].directoryRefreshMs,
          },
          clock: wallClock,
          report: (event) => {
            if (event.type === 'state' && event.from.kind === 'booting' && event.to.kind === 'catching-up')
              started.add(module.id);
            onEvent(module.id, event);
          },
        }),
      );
    }
    if (solana !== undefined) {
      const endpoints = endpointsFromEnv(solanaChain, urls);
      if (endpoints.length === 0) throw new EnvError([], `no RPC endpoint is configured for ${solanaChain.id}`);
      const found = await sql<{
        chain_no: number;
      }>`SELECT chain_no FROM network.chains WHERE caip2 = ${solanaChain.id}`.execute(db);
      const chainNo = found.rows[0]?.chain_no;
      if (chainNo === undefined) throw new Error(`${solanaChain.id} is not in network.chains`);
      const solanaLease = databaseLease(db, { kind: 'indexer', scope: solanaChain.slug.toLowerCase(), holder });
      runners.set(
        solanaChain.id,
        createSolanaChain({
          db,
          chainNo,
          transport: createTransport({
            spec: solanaChain,
            endpoints,
            settings: defaultTransportSettings,
            clock: { now: wallClock.now },
            fetch,
            log: { warn: (fields, message) => log.warn(fields, message) },
          }),
          lease: {
            ...solanaLease,
            acquire: async (ttlMs) => {
              try {
                const acquired = await solanaLease.acquire(ttlMs);
                started.add(solanaChain.id);
                return acquired;
              } catch (error) {
                started.delete(solanaChain.id);
                throw error;
              }
            },
          },
          clock: wallClock,
          settings: {
            runtime: () => current()['indexer.runtime'],
            solana: () => current()['indexer.solana'],
            refreshMs: () => current()['indexer.engine'].directoryRefreshMs,
          },
          report: solana.onEvent,
        }),
      );
    }
  } catch (error) {
    await undo();
    throw error;
  }

  const chains = solana === undefined ? registry.chains : [...registry.chains, { id: solanaChain.id }];
  const chainIds = chains.map((chain) => chain.id);
  const running = start({
    chains,
    run: async (chain, signal) => {
      started.delete(chain);
      try {
        await (runners.get(chain) as Runner)(chain, signal);
      } finally {
        started.delete(chain);
      }
    },
    clock: wallClock,
    settings: () => current()['indexer.runtime'],
    onCrash: (event) =>
      log.warn({ chain: event.chain, err: event.error, restartInMs: event.restartInMs }, 'runner crashed'),
    onHalt: (event) => {
      halted.add(event.chain);
      log.error({ chain: event.chain, err: event.error }, 'chain halted: crash loop');
    },
  });
  return {
    engine: running,
    db,
    ready: async () => {
      const chainsReady = () => halted.size === 0 && chainIds.every((id) => started.has(id));
      if (!chainsReady()) return false;
      await Promise.all([sql`SELECT 1`.execute(db), redis.ping()]);
      return chainsReady();
    },
    stop: async () => {
      const { drained, failures } = await running.stop();
      for (const failure of failures) onError(failure.error, `supervisor ${failure.chain}`);
      await undo();
      return { drained };
    },
  };
}
