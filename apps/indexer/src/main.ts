import { solanaChain } from '@invictus/chains';
import { EnvError } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import config from '../config.ts';
import pkg from '../package.json' with { type: 'json' };
import type { SolanaEvent } from './chains/solana/runner.ts';
import { buildRegistry, ConfigError, selectChains } from './engine/registry.ts';
import type { RunnerEvent } from './engine/runner.ts';
import { loadEnv } from './env.ts';
import { startIndexer } from './indexer.ts';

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

/** One line for what the Solana chain reports. */
function describeSolana(
  event: SolanaEvent,
): [level: 'debug' | 'info' | 'warn', fields: Record<string, unknown>, message: string] {
  switch (event.type) {
    case 'state':
      return ['info', { from: event.from, to: event.to }, 'chain state'];
    case 'poll':
      return ['debug', { ...event }, 'poll'];
    case 'refused':
      return ['warn', { pool: event.pool, count: event.count, reason: event.reason }, 'swaps refused'];
    case 'gap':
      return ['warn', { pool: event.pool }, 'swaps outran the pages read, a history read repairs them'];
    case 'unresolved':
      return ['warn', { pool: event.pool, attempts: event.attempts }, 'finalized swap reads exhausted'];
    case 'failed':
      return ['warn', { err: event.error }, 'read failed, retried on the next poll'];
  }
}

try {
  const env = loadEnv();
  // Solana is not an EVM module of the registry: it runs when its chain id is named.
  const named = env.INDEXER_CHAINS;
  const solana = named?.includes(solanaChain.id) ?? false;
  const evm = named?.filter((id) => id !== solanaChain.id);
  const registry = selectChains(buildRegistry(config), evm);
  const chainIds = [...registry.chains.map((chain) => chain.id), ...(solana ? [solanaChain.id] : [])];
  const log = createLogger({
    service: 'indexer',
    role: chainIds.join(','),
    version: pkg.version,
    env: env.INVICTUS_ENV,
    secrets: Object.values(env).filter((value): value is string => typeof value === 'string'),
  });
  log.info({ chains: chainIds.length, pairs: registry.pairs.length }, 'indexer starting');
  const running = await startIndexer({
    env,
    registry,
    log,
    ...(solana && {
      solana: {
        onEvent: (event: SolanaEvent) => {
          const [level, fields, message] = describeSolana(event);
          log[level]({ chain: solanaChain.id, ...fields }, message);
        },
      },
    }),
    onEvent: (chain, event) => {
      const [level, fields, message] = describe(event);
      log[level]({ chain, ...fields }, message);
    },
  });
  const stop = async () => {
    const { drained } = await running.stop();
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
  // A bad configuration stops the process at start with its reason, not a stack.
  if (!(error instanceof ConfigError || error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
