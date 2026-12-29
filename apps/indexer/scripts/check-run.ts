// Independently compares stored canonical Ethereum swaps against bounded, ordered `eth_getLogs` ranges.
//
//   DATABASE_URL=… RPC_ETHEREUM_FREE=<independent operator> \
//     node scripts/check-run.ts --from 21000000 --to 21000200 [--span 100] [--timeout-ms 60000]
//
// Exit code 0 when nonempty scope and all keys/amounts/tick-state match, 1 on diff or empty scope, 2 on usage/timeout/IO error.
import {
  createHeaderRing,
  createTransport,
  defaultTransportSettings,
  endpointsFromEnv,
  evmChains,
  getLogsWithHeaders,
  readHead,
  readHeaderAt,
} from '@invictus/chains';
import { createChainId } from '@invictus/core';
import { type DB, getCheckpoint } from '@invictus/db';
import { systemClock } from '@invictus/observability';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { loadEnv } from '../src/env.ts';
import {
  type ChainSwap,
  compareSwaps,
  decodeSwapLog,
  ETHEREUM_SWAP_SELECTORS,
  type EthereumSwapVariant,
  MAX_SPAN,
  ProofTimeoutError,
  readOrderedLogRanges,
  type StoredSwap,
  withDeadline,
} from './swap-proof.ts';

const ADDRESS_BATCH = 100;
const HEADER_CONCURRENCY = 4;
const MAX_TOPIC_VALUES = 32;

type ScopedPool = Readonly<{
  poolId: string;
  poolRef: string;
  variant: EthereumSwapVariant;
  poolManager: string | null;
}>;

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  return value;
};

const positiveInt = (name: string, fallback?: number): number => {
  const raw = argument(name);
  if (raw === undefined) {
    if (fallback !== undefined) return fallback;
    throw new Error(`--${name} is required`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`--${name} must be a non-negative integer`);
  return value;
};

const hasFlag = (name: string): boolean => process.argv.includes(`--${name}`);

const chunk = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const isEthereumVariant = (key: string): key is EthereumSwapVariant => Object.hasOwn(ETHEREUM_SWAP_SELECTORS, key);

const remainingBudgetMs = (deadlineMs: number, timeoutMs: number): number => {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw new ProofTimeoutError(timeoutMs);
  return remaining;
};

function readSnapshot(db: Kysely<DB>, chain: string, from: number, to: number) {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      const found = await sql<{ chain_no: number }>`SELECT chain_no FROM network.chains WHERE caip2 = ${chain}`.execute(
        trx,
      );
      const chainNo = found.rows[0]?.chain_no;
      if (chainNo === undefined) throw new Error(`${chain} is not in network.chains`);

      const checkpoint = await getCheckpoint(trx, { chainNo, dataset: 'swaps' });
      if (checkpoint === undefined || checkpoint.cursor_hash === null) {
        throw new Error(`no stored swap checkpoint for ${chain}`);
      }
      const checkpointBlock = String(checkpoint.cursor_block);
      if (BigInt(to) > BigInt(checkpointBlock)) {
        throw new Error(`--to ${to} is past the stored swap checkpoint ${checkpointBlock}`);
      }

      const poolRows = await sql<{
        pool_id: string;
        pool_ref: string;
        protocol_slug: string;
        variant_slug: string;
        pool_manager: string | null;
      }>`
        SELECT
          p.pool_id::text AS pool_id,
          '0x' || p.pool_ref_hex AS pool_ref,
          pr.slug AS protocol_slug,
          v.slug AS variant_slug,
          CASE WHEN m.address IS NOT NULL THEN '0x' || encode(m.address, 'hex') ELSE NULL END AS pool_manager
        FROM market.pools p
        JOIN dex.variants v ON v.variant_id = p.variant_id
        JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
        LEFT JOIN dex.contracts m ON m.deployment_id = p.deployment_id AND m.role = 'pool_manager'
        WHERE p.chain_no = ${chainNo}
      `.execute(trx);

      const scopedPools: ScopedPool[] = [];
      for (const row of poolRows.rows) {
        const key = `${row.protocol_slug}/${row.variant_slug}`;
        if (!isEthereumVariant(key)) continue;
        scopedPools.push({
          poolId: row.pool_id,
          poolRef: row.pool_ref.toLowerCase(),
          variant: key,
          poolManager: row.pool_manager?.toLowerCase() ?? null,
        });
      }
      if (scopedPools.length === 0) throw new Error(`no scoped Ethereum pools found in market.pools for ${chain}`);

      const storedRows = await trx
        .selectFrom('market.swaps')
        .select([
          'pool_id',
          'block_number',
          'block_hash',
          'tx_hash',
          'tx_index',
          'event_index',
          'event_ordinal',
          'amount0',
          'amount1',
          'sqrt_price',
          'tick',
          'liquidity',
        ])
        .where('chain_no', '=', chainNo)
        .where(
          'pool_id',
          'in',
          scopedPools.map((pool) => pool.poolId),
        )
        .where('block_number', '>=', String(from))
        .where('block_number', '<=', String(to))
        .orderBy('block_number', 'asc')
        .orderBy('tx_index', 'asc')
        .orderBy('event_index', 'asc')
        .orderBy('event_ordinal', 'asc')
        .execute();

      return { checkpointBlock, scopedPools, storedRows };
    });
}

async function main(): Promise<number> {
  const startedAt = Date.now();
  const env = loadEnv();
  if (env.DATABASE_URL === undefined) throw new Error('DATABASE_URL is not set');

  const chain = createChainId(argument('chain') ?? 'eip155:1');
  const from = positiveInt('from');
  const to = positiveInt('to');
  if (from > to) throw new Error(`--from ${from} is after --to ${to}`);
  const span = positiveInt('span', 100);
  if (span < 1 || span > MAX_SPAN) throw new Error(`--span must be between 1 and ${MAX_SPAN}`);
  const timeoutMs = positiveInt('timeout-ms', 60_000);
  if (timeoutMs < 1) throw new Error('--timeout-ms must be positive');
  const deadlineMs = startedAt + timeoutMs;
  const allowEmpty = hasFlag('allow-empty');

  const spec = evmChains.find((candidate) => candidate.id === chain);
  if (spec === undefined) throw new Error(`${chain} is not an EVM chain this repository reads`);
  const urls = Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value] as const] : [])),
  );
  const endpoints = endpointsFromEnv(spec, urls);
  if (endpoints.length !== 1) {
    throw new Error(
      `exactly one endpoint must be configured for ${chain} (the independent operator), found ${endpoints.length}`,
    );
  }

  const transport = createTransport({
    spec,
    endpoints,
    settings: defaultTransportSettings,
    clock: systemClock,
    fetch,
    log: { warn: (fields, message) => process.stderr.write(`${message} ${JSON.stringify(fields)}\n`) },
  });

  const ring = createHeaderRing(MAX_SPAN * 2);
  const head = await withDeadline(deadlineMs, timeoutMs, () => readHead(transport, 'live', ring));
  if (to > head.number) throw new Error(`--to ${to} is past the operator head ${head.number}`);

  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: remainingBudgetMs(deadlineMs, timeoutMs),
    options: `-c statement_timeout=${timeoutMs}`,
  });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });

  const { checkpointBlock, scopedPools, storedRows } = await withDeadline(deadlineMs, timeoutMs, () =>
    readSnapshot(db, chain, from, to),
  ).finally(() => db.destroy());

  const contractPools = new Map<string, ScopedPool>();
  const singletonManagers = new Map<string, ScopedPool[]>();
  const poolById = new Map<string, ScopedPool>();
  for (const p of scopedPools) {
    poolById.set(p.poolId, p);
    if (p.variant === 'uniswap/v4') {
      if (p.poolManager === null) throw new Error(`uniswap/v4 pool ${p.poolRef} has no pool_manager contract`);
      const list = singletonManagers.get(p.poolManager) ?? [];
      list.push(p);
      singletonManagers.set(p.poolManager, list);
    } else {
      contractPools.set(p.poolRef, p);
    }
  }

  const chainSwaps: ChainSwap[] = [];
  const contractAddresses = [...contractPools.keys()];
  const contractTopics = [
    ETHEREUM_SWAP_SELECTORS['uniswap/v2'],
    ETHEREUM_SWAP_SELECTORS['uniswap/v3'],
    ETHEREUM_SWAP_SELECTORS['pancake/v3'],
    ETHEREUM_SWAP_SELECTORS['metric/omm'],
  ];

  const readHistoricalLogs = (query: {
    fromBlock: number;
    toBlock: number;
    address: readonly string[];
    topics: readonly string[];
    indexed?: readonly (readonly string[] | null)[];
  }) =>
    getLogsWithHeaders(
      transport,
      'live',
      query,
      ring,
      (block) => readHeaderAt(transport, 'live', block, ring),
      HEADER_CONCURRENCY,
    ).then(({ logs }) => logs);

  for (const addresses of chunk(contractAddresses, ADDRESS_BATCH)) {
    const logs = await readOrderedLogRanges({
      fromBlock: from,
      toBlock: to,
      span,
      timeoutMs: remainingBudgetMs(deadlineMs, timeoutMs),
      fetchLogs: (start, end) =>
        readHistoricalLogs({ fromBlock: start, toBlock: end, address: addresses, topics: contractTopics }),
    });
    for (const log of logs) {
      const scoped = contractPools.get(log.address.toLowerCase());
      if (scoped === undefined) continue;
      const expectedSelector = ETHEREUM_SWAP_SELECTORS[scoped.variant];
      if (log.topics[0]?.toLowerCase() !== expectedSelector) continue;
      chainSwaps.push(decodeSwapLog(scoped.variant, log));
    }
  }

  const v4Selector = ETHEREUM_SWAP_SELECTORS['uniswap/v4'];
  for (const [manager, pools] of singletonManagers) {
    const poolIds = pools.map((p) => p.poolRef);
    const v4Set = new Set(poolIds);
    for (const idBatch of chunk(poolIds, MAX_TOPIC_VALUES)) {
      const logs = await readOrderedLogRanges({
        fromBlock: from,
        toBlock: to,
        span,
        timeoutMs: remainingBudgetMs(deadlineMs, timeoutMs),
        fetchLogs: (start, end) =>
          readHistoricalLogs({
            fromBlock: start,
            toBlock: end,
            address: [manager],
            topics: [v4Selector],
            indexed: [idBatch],
          }),
      });
      for (const log of logs) {
        const decoded = decodeSwapLog('uniswap/v4', log);
        if (v4Set.has(decoded.poolRef)) chainSwaps.push(decoded);
      }
    }
  }

  const storedSwaps: StoredSwap[] = storedRows.map((row) => {
    const scoped = poolById.get(row.pool_id);
    if (scoped === undefined) throw new Error(`unexpected pool_id ${row.pool_id}`);
    return {
      poolId: row.pool_id,
      poolRef: scoped.poolRef,
      poolManager: scoped.poolManager,
      variant: scoped.variant,
      blockNumber: BigInt(row.block_number),
      blockHash: `0x${row.block_hash.toString('hex').toLowerCase()}`,
      txHash: `0x${row.tx_hash.toString('hex').toLowerCase()}`,
      txIndex: row.tx_index,
      eventIndex: row.event_index,
      eventOrdinal: row.event_ordinal,
      amount0: BigInt(row.amount0),
      amount1: BigInt(row.amount1),
      sqrtPrice: row.sqrt_price === null ? null : BigInt(row.sqrt_price),
      tick: row.tick,
      liquidity: row.liquidity === null ? null : BigInt(row.liquidity),
    };
  });

  const report = compareSwaps({ chainSwaps, storedSwaps, allowEmpty });
  process.stdout.write(
    `${JSON.stringify({
      chain,
      from,
      to,
      span,
      timeoutMs,
      elapsedMs: Date.now() - startedAt,
      pools: scopedPools.length,
      checkpointBlock,
      ...report,
      rpcStats: transport.stats(),
    })}\n`,
  );
  return report.ok ? 0 : 1;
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
