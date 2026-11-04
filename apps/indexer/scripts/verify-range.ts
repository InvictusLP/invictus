// Compares the swaps stored for a block range with another operator's answer and prints the differences.
//
//   DATABASE_URL=… RPC_ROBINHOOD_SECONDARY=<the other operator> \
//     node scripts/verify-range.ts --chain eip155:4663 --from 1000 --to 2000 [--span 200]
//
// Exactly one endpoint may be configured for the chain, and it must be the operator being compared against: with
// several, the transport answers from the first that works, which could be the operator we already follow. Exit code 0 when the
// two agree, 1 on any difference, 2 on a usage or read error. Nothing is written.
import { createTransport, defaultTransportSettings, endpointsFromEnv, evmChains } from '@invictus/chains';
import { createChainId } from '@invictus/core';
import type { DB } from '@invictus/db';
import { systemClock } from '@invictus/observability';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import config from '../config.ts';
import { auditRange } from '../src/engine/audit/range.ts';
import { defaultAuditSettings } from '../src/engine/audit/settings.ts';
import { auditReads } from '../src/engine/follow/evm/audit-reads.ts';
import { topicsOf } from '../src/engine/indexing/topics.ts';
import { buildRegistry } from '../src/engine/registry.ts';
import { loadEnv } from '../src/env.ts';

/** Blocks read at once from the other operator: headers and logs of one span are held in memory together. */
const MAX_SPAN = 1000;

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = process.argv[at + 1];
  // An option given without its value is a mistake, not the same as leaving it out.
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  return value;
};
const block = (name: string): number => {
  const value = Number(argument(name));
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`--${name} must be a block number`);
  return value;
};

async function main(): Promise<number> {
  const env = loadEnv();
  if (env.DATABASE_URL === undefined) throw new Error('DATABASE_URL is not set');
  const chain = createChainId(argument('chain') ?? '');
  const [from, to] = [block('from'), block('to')];
  if (from > to) throw new Error(`--from ${from} is after --to ${to}`);
  const span = argument('span') === undefined ? 200 : block('span');
  if (span < 1 || span > MAX_SPAN) throw new Error(`--span must be between 1 and ${MAX_SPAN}`);
  const spec = evmChains.find((candidate) => candidate.id === chain);
  if (spec === undefined) throw new Error(`${chain} is not an EVM chain this repository reads`);
  const urls = Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value] as const] : [])),
  );
  const endpoints = endpointsFromEnv(spec, urls);
  if (endpoints.length !== 1)
    throw new Error(
      `exactly one endpoint must be configured for ${chain} (the operator to compare against), found ${endpoints.length}`,
    );

  const transport = createTransport({
    spec,
    endpoints,
    settings: defaultTransportSettings,
    clock: systemClock,
    fetch,
    log: { warn: (fields, message) => process.stderr.write(`${message} ${JSON.stringify(fields)}\n`) },
  });
  const topics = topicsOf(buildRegistry(config).pairsOf(chain), 'Swap');
  if (topics.length === 0) throw new Error(`${chain} has no Swap event to compare`);
  const other = auditReads(transport, topics, () => ({
    span,
    headerConcurrency: defaultAuditSettings.headerConcurrency,
  }));
  const head = await other.head();
  if (to > head) throw new Error(`--to ${to} is past the other operator's head ${head}`);

  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  try {
    const found = await sql<{ chain_no: number }>`SELECT chain_no FROM network.chains WHERE caip2 = ${chain}`.execute(
      db,
    );
    const chainNo = found.rows[0]?.chain_no;
    if (chainNo === undefined) throw new Error(`${chain} is not in network.chains`);
    const pools = await sql<{ ref: string }>`
      SELECT encode(pool_ref, 'hex') AS ref FROM market.pools WHERE chain_no = ${chainNo}`.execute(db);
    const refs = new Set(pools.rows.map((pool) => pool.ref));
    const report = await auditRange({
      from,
      to,
      span,
      receiptConcurrency: defaultAuditSettings.receiptConcurrency,
      refs,
      stored: async (start, end) =>
        (
          await db
            .selectFrom('market.swaps')
            .select(['block_hash', 'event_index', 'tx_hash'])
            .where('chain_no', '=', chainNo)
            .where('block_number', '>=', String(start))
            .where('block_number', '<=', String(end))
            .execute()
        ).map((swap) => ({
          blockHash: `0x${swap.block_hash.toString('hex')}`,
          logIndex: swap.event_index,
          txHash: `0x${swap.tx_hash.toString('hex')}`,
        })),
      logs: other.logs,
      receiptBlock: other.receiptBlock,
    });
    const missing = report.repair.map((log) => ({
      block: Number(BigInt(log.blockNumber)),
      logIndex: Number(BigInt(log.logIndex)),
    }));
    const surplus = report.remove.map((event) => ({ blockHash: event.blockHash, logIndex: event.logIndex }));
    process.stdout.write(
      `${JSON.stringify({ chain, from, to, ...report.compared, missing, surplus, unsettled: report.unsettled })}\n`,
    );
    return missing.length + surplus.length + report.unsettled === 0 ? 0 : 1;
  } finally {
    await db.destroy();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  },
);
