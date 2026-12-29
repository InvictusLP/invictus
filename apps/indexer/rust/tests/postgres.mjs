// Run the entire script through the shared build gate. Only the two new
// Testcontainer databases are passed to writers. No local stack is consulted.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { isDeepStrictEqual } from 'node:util';
import { startCheckpoint } from '@invictus/db';
import { startPostgres } from '@invictus/db/tests';
import { sql } from 'kysely';
import { emptyDraft } from '../../src/engine/define.ts';
import { createBatchContext } from '../../src/engine/indexing/context.ts';
import { createDecoder } from '../../src/engine/indexing/decode.ts';
import { dispatch } from '../../src/engine/indexing/dispatch.ts';
import { takeCheckpoint } from '../../src/engine/runtime/lease.ts';
import { flush } from '../../src/engine/store/flush.ts';
import { loadDeployments, registerCreated } from '../../src/engine/store/register.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { v3Variant } from '../../src/protocols/uniswap/v3.ts';
import { v4Variant } from '../../src/protocols/uniswap/v4.ts';
import { CHAIN_NO, createTestDatabase } from '../../tests/integration/database.ts';
import { liquidityAt, outputOf, POOLS, swapAt } from '../../tests/integration/fixtures.ts';

const archive = JSON.parse(
  readFileSync(new URL('../../../../packages/db/tests/fixtures/robinhood-swaps.json', import.meta.url), 'utf8'),
);
const keyOf = ({ variant, log }) => (variant === 'v3' ? log.address : `${log.address}:${log.topics[1]}`);
const pools = [...new Set(archive.map(keyOf))];
// The integration database supplies test scales and a pair. The observations
// supply every log, timestamp, pool reference and event identity.
async function seed(owner) {
  for (const pool of pools.slice(1)) {
    const ref = Buffer.from(pool.split(':')[1].slice(2), 'hex');
    await sql`INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,
      token0_id,token1_id,fee_kind,tick_spacing)
      VALUES (${CHAIN_NO},2,'tick','singleton',2,${ref},1,1,2,'dynamic',60)`.execute(owner);
  }
}
function recorded() {
  const drafts = new Map(pools.map((pool) => [pool, emptyDraft()]));
  const batch = createBatchContext('eip155:4663', drafts);
  for (const row of archive) {
    const { variant, log } = row;
    const source = variant === 'v3' ? 'Pool' : 'PoolManager';
    const spec = variant === 'v3' ? v3Variant : v4Variant;
    const decode = createDecoder(`uniswap/${variant}`, new Map(Object.entries(spec.sources)));
    const event = decode(log, source, log.blockTimestamp * 1000);
    if (!event.args) throw Error('Undecodable recorded log');
    dispatch([event], () => ({ pool: keyOf(row), handler: spec.handlers[event.key] }), batch);
  }
  const output = batch.output();
  if (output.swaps.length !== archive.length) throw Error('Dropped recorded log');
  return output;
}
const container = await startPostgres();
async function reference(db) {
  const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
  await startCheckpoint(db, key);
  await takeCheckpoint(db, key);
  const start = await takeCheckpoint(db, key);
  const first = swapAt(POOLS[0], 1800000030, 1, 1n << 96n, 10n);
  const second = swapAt(POOLS[0], 1800000050, 2, 2n << 96n, 20n);
  const older = swapAt(POOLS[0], 1799999800, 3, 3n << 96n, 30n);
  const changes = [
    liquidityAt(POOLS[0], first.event.block, 0, -60, 60, 20n),
    liquidityAt(POOLS[0], second.event.block, 1, -60, 60, -10n),
  ];
  const deployments = await loadDeployments(db, CHAIN_NO);
  const [emitter] = [...deployments].find(([, d]) => d.variant === 'v3');
  const token = (byte) => ({ kind: 'address', value: '0x' + byte.repeat(20) });
  const registration = {
    pool: POOLS[1],
    event: { ...older.event, emitter },
    info: { token0: token('33'), token1: token('44'), tickSpacing: 60, feePpb: 3000000n },
  };
  for (const expected of [1, 0]) {
    const result = await registerCreated(db, 'eip155:4663', CHAIN_NO, deployments, [registration]);
    if (result.registered !== expected) throw Error('Unexpected registration result');
  }
  const point = ({ event }) => ({ block: BigInt(event.block), hash: Buffer.from(event.blockHash.slice(2), 'hex') });
  const directory = new Map([[POOLS[0], { poolId: '1', decimals0: 18, decimals1: 6 }]]);
  const base = { db, chainNo: CHAIN_NO, directory };
  const recordedDirectory = new Map(
    pools.map((key, i) => [key, { poolId: String(i + 2), decimals0: 18, decimals1: 6 }]),
  );
  const output = recorded();
  await flush({
    ...base,
    directory: recordedDirectory,
    expect: start.revision,
    tip: point(output.swaps.at(-1)),
    forkBound: 64,
    output,
  });
  for (const expect of [start.revision + 1n, start.revision + 2n])
    await flush({
      ...base,
      expect,
      tip: point(second),
      forkBound: 64,
      output: outputOf([older, first, second], changes),
    });
  await rollback({ ...base, expect: start.revision + 3n, to: point(first) });
}
async function compare(a, b) {
  let differences = 0;
  for (const table of [
    'network.checkpoints',
    'market.pools',
    'market.pairs',
    'asset.tokens',
    'market.swaps',
    'market.pool_state',
    'market.candles_ltf',
    'market.candles_htf',
    'market.candle_coverage',
    'market.pool_depth_changes',
    'market.pool_depth',
    'market.pool_invalidations',
    'system.outbox',
  ]) {
    const rows = async (db) =>
      (
        await sql`SELECT (to_jsonb(r)-'updated_at'-'created_at')::text AS row FROM ${sql.table(table)} r ORDER BY 1`.execute(
          db,
        )
      ).rows.map((r) => JSON.parse(r.row, (_k, v, ctx) => (typeof v === 'number' ? { number: ctx.source } : v)));
    const [left, right] = await Promise.all([rows(a), rows(b)]);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      for (const key of new Set([...Object.keys(left[i] ?? {}), ...Object.keys(right[i] ?? {})])) {
        if (!isDeepStrictEqual(left[i]?.[key], right[i]?.[key])) {
          // Column default now() is evaluated on independent database clocks.
          if (table === 'market.pairs' && key === 'decided_at' && left[i]?.[key] && right[i]?.[key]) {
            console.log(table, i, key, 'database clock differs');
            continue;
          }
          console.error(table, i, key, left[i]?.[key], right[i]?.[key]);
          differences++;
        }
      }
    }
    console.log(table, left.length, right.length);
  }
  if (differences) throw new Error(`${differences} field differences`);
}
try {
  const refs = [POOLS[0], pools[0]].map((s) => Buffer.from(s.slice(2), 'hex'));
  const ts = await createTestDatabase(container.url, refs);
  try {
    const rust = await createTestDatabase(container.url, refs);
    try {
      if (ts.url === rust.url) throw new Error('Expected isolated databases');
      await seed(ts.owner);
      await seed(rust.owner);
      await reference(ts.indexer);
      execFileSync(
        'cargo',
        [
          'test',
          '--locked',
          '-p',
          'invictus-indexer',
          '--features',
          'live-store',
          '--test',
          'postgres',
          '--',
          '--ignored',
        ],
        { stdio: 'inherit', env: { ...process.env, CARGO_BUILD_JOBS: '2', INDEXER_TEST_CONTAINER: rust.url } },
      );
      await compare(ts.owner, rust.owner);
    } finally {
      await rust.close();
    }
  } finally {
    await ts.close();
  }
} finally {
  await container.stop();
}
