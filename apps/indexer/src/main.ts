import { EnvError } from '@invictus/config';
import { createLogger, serveProbes } from '@invictus/observability';
import config from '../config.ts';
import pkg from '../package.json' with { type: 'json' };
import { buildRegistry, ConfigError, selectChains } from './engine/registry.ts';
import type { RunnerEvent } from './engine/runner.ts';
import { loadEnv } from './env.ts';
import { type Running, startIndexer } from './indexer.ts';

/** One line for what a chain reports: state changes, reorgs, audits and a batch summary at debug level. */
function describe(
  event: RunnerEvent,
): [level: 'debug' | 'info' | 'warn', fields: Record<string, unknown>, message: string] {
  switch (event.type) {
    case 'state':
      return ['info', { from: event.from.kind, to: event.to.kind }, 'chain state'];
    case 'reorg':
      return ['warn', { depth: event.depth, to: event.to, pools: event.pools }, 'reorg rolled back'];
    case 'audit':
      return [
        event.repaired + event.removed + event.unsettled > 0 ? 'warn' : 'debug',
        {
          from: event.from,
          to: event.to,
          repaired: event.repaired,
          removed: event.removed,
          unsettled: event.unsettled,
        },
        'audit',
      ];
    case 'refold':
      return ['info', { pools: event.pools, swaps: event.swaps }, 'candles folded once decimals were known'];
    case 'audit-moved':
      return [
        'warn',
        { from: event.range.from, to: event.range.to, moved: event.moved },
        'audit queue full, range moved to the re-check',
      ];
    case 'audit-failed':
      return [
        'warn',
        { from: event.from, to: event.to, retryInMs: event.retryInMs },
        'audit could not read the other operator',
      ];
    case 'batch':
      return ['debug', { ...event }, 'batch'];
    case 'structures':
      return ['debug', { sizes: event.sizes }, 'structures'];
  }
}

// Opened before the chains start, so a start that fails must close it or the process would not exit.
let probes: Awaited<ReturnType<typeof serveProbes>> | undefined;
try {
  const env = loadEnv();
  const registry = selectChains(buildRegistry(config), env.INDEXER_CHAINS);
  const log = createLogger({
    service: 'indexer',
    role: registry.chains.map((chain) => chain.id).join(','),
    version: pkg.version,
    env: env.INVICTUS_ENV,
    secrets: Object.values(env).filter((value): value is string => typeof value === 'string'),
  });
  log.info({ chains: registry.chains.length, pairs: registry.pairs.length }, 'indexer starting');
  // Alive from the start, ready once the chains run and while their stores answer and none has halted.
  const lifecycle = { draining: false };
  let started: Running | undefined;
  probes = await serveProbes({
    host: env.HEALTH_HOST,
    port: env.HEALTH_PORT,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
    lifecycle,
    ready: async () => (await started?.ready()) ?? false,
  });
  const running = await startIndexer({
    env,
    registry,
    log,
    onEvent: (chain, event) => {
      const [level, fields, message] = describe(event);
      log[level]({ chain, ...fields }, message);
    },
  });
  started = running;
  const stop = async () => {
    lifecycle.draining = true;
    const { drained } = await running.stop();
    await probes?.close();
    log.info({ drained }, 'indexer stopped');
    process.exit(drained ? 0 : 1);
  };
  const shutdown = () =>
    void stop().catch((error: unknown) => {
      log.error({ err: error }, 'indexer stop failed');
      process.exit(1);
    });
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
} catch (error) {
  await probes?.close();
  // A bad configuration stops the process at start with its reason, not a stack.
  if (!(error instanceof ConfigError || error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
