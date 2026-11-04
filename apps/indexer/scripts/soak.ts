// Runs the indexer against the chains configured in the environment for hours and reports head lag, batch time and the
// peak size of every bounded structure. One command:
//
//   docker compose up -d --wait && DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus pnpm --filter @invictus/db migrate
//   INVICTUS_ENV=local DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus CACHE_REDIS_URL=redis://127.0.0.1:6390 \
//     RPC_ROBINHOOD_PRIMARY=… pnpm --filter @invictus/indexer soak -- --hours 24
//
// It refuses to run outside INVICTUS_ENV=local. A chain missing from the local database is added to it. The summary is
// one JSON line; the exit code is 1 when a structure passed its capacity (I9) or a chain ended halted, 0 otherwise.
// Memory is bounded by the node flag in the `soak` script and by the structures it reports.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createLogger } from '@invictus/observability';
import pg from 'pg';
import config from '../config.ts';
import { buildRegistry, selectChains } from '../src/engine/registry.ts';
import type { RunnerEvent } from '../src/engine/runner.ts';
import { loadEnv } from '../src/env.ts';
import { startIndexer } from '../src/indexer.ts';

const MAX_LAG = 1000;
const MAX_MS = 5000;

const argument = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(`--${name}`);
  const value = at === -1 ? fallback : Number(process.argv[at + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be a positive number`);
  return value;
};

/** Counts per whole value, clamped at the top: its size never grows however long it runs. */
function histogram(top: number) {
  const counts = new Array<number>(top + 1).fill(0);
  let total = 0;
  return {
    add(value: number) {
      const at = Math.min(top, Math.max(0, Math.round(value)));
      counts[at] = (counts[at] ?? 0) + 1;
      total++;
    },
    quantile(q: number): number {
      let seen = 0;
      for (let value = 0; value <= top; value++) {
        seen += counts[value] as number;
        if (seen >= q * total) return value;
      }
      return top;
    },
    total: () => total,
  };
}

const env = loadEnv();
if (env.INVICTUS_ENV !== 'local') throw new Error('the soak runs only with INVICTUS_ENV=local');
const hours = argument('hours', 1);
const sampleSeconds = argument('sample-s', 10);
const registry = selectChains(buildRegistry(config), env.INDEXER_CHAINS);
const log = createLogger({
  service: 'indexer-soak',
  role: 'soak',
  version: '0.0.0',
  env: env.INVICTUS_ENV,
  secrets: Object.values(env).filter((value): value is string => typeof value === 'string'),
  level: 'warn',
});

const lag = histogram(MAX_LAG);
const flushMs = histogram(MAX_MS);
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
const peaks = new Map<string, { peak: number; capacity: number }>();
const totals = {
  batches: 0,
  swaps: 0,
  skipped: 0,
  quarantined: 0,
  reorgs: 0,
  auditRepaired: 0,
  auditUnsettled: 0,
  auditMoved: 0,
};
const states = new Map<string, string>();
let rssPeak = 0;

const onEvent = (chain: string, event: RunnerEvent) => {
  switch (event.type) {
    case 'state':
      states.set(chain, event.to.kind);
      break;
    case 'batch':
      totals.batches++;
      totals.swaps += event.swaps;
      totals.skipped += event.skipped;
      totals.quarantined += event.quarantined;
      lag.add(event.lagBlocks);
      flushMs.add(event.flushMs);
      break;
    case 'reorg':
      totals.reorgs++;
      break;
    case 'audit':
      totals.auditRepaired += event.repaired;
      totals.auditUnsettled += event.unsettled;
      break;
    case 'audit-moved':
      totals.auditMoved++;
      break;
    case 'structures':
      for (const { name, size, capacity } of event.sizes) {
        const key = `${chain}/${name}`;
        peaks.set(key, { peak: Math.max(peaks.get(key)?.peak ?? 0, size), capacity });
      }
      break;
  }
};

// A chain absent from the local database is added, so a fresh `docker compose` stack can soak.
const setup = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 });
for (const chain of registry.chains)
  await setup.query(
    `INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
     SELECT (SELECT coalesce(max(chain_no), 0) + 1 FROM network.chains), $1, 'robinhood', 'evm', 'Robinhood Chain', 1, 1,
       1000
     WHERE NOT EXISTS (SELECT 1 FROM network.chains WHERE caip2 = $1)`,
    [chain.id],
  );
await setup.end();

const running = await startIndexer({ env, registry, log, onEvent });

const sampler = setInterval(() => {
  rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
  process.stderr.write(
    `soak ${new Date().toISOString()} batches=${totals.batches} lagP95=${lag.quantile(0.95)} states=${JSON.stringify(Object.fromEntries(states))}\n`,
  );
}, sampleSeconds * 1000);

const finish = async (reason: string) => {
  clearInterval(sampler);
  loop.disable();
  const { drained } = await running.stop();
  const over = [...peaks].filter(([, { peak, capacity }]) => peak > capacity).map(([name]) => name);
  const halted = [...states].filter(([, state]) => state === 'halted').map(([chain]) => chain);
  const summary = {
    reason,
    hours,
    drained,
    ...totals,
    // Blocks behind the head after each batch; Robinhood's blocks are 100 ms, so milliseconds are blocks × 100.
    lagBlocks: { p50: lag.quantile(0.5), p95: lag.quantile(0.95), p99: lag.quantile(0.99), samples: lag.total() },
    batchMs: { p50: flushMs.quantile(0.5), p95: flushMs.quantile(0.95), p99: flushMs.quantile(0.99) },
    eventLoopLagMs: { p99: Math.round(loop.percentile(99) / 1e6) },
    rssPeakMb: Math.round(rssPeak / 1024 / 1024),
    structures: Object.fromEntries(peaks),
    overCapacity: over,
    halted,
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exit(over.length + halted.length === 0 && drained ? 0 : 1);
};
setTimeout(() => void finish('duration'), hours * 3_600_000);
process.once('SIGINT', () => void finish('interrupted'));
process.once('SIGTERM', () => void finish('interrupted'));
