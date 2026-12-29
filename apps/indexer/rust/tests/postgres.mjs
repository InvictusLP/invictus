// Run the entire script through the shared build gate. Only the two new
// Testcontainer databases are passed to writers. No local stack is consulted.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { startCheckpoint } from '@invictus/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { takeCheckpoint } from '../../src/engine/runtime/lease.ts';
import { flush } from '../../src/engine/store/flush.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { CHAIN_NO, createTestDatabase } from '../../tests/integration/database.ts';
import { outputOf, POOLS, swapAt } from '../../tests/integration/fixtures.ts';

const compose = readFileSync(
  new URL('../../../../infra/compose/compose-base.yaml', import.meta.url),
  'utf8',
).replaceAll('\r', '');
const image = compose.match(/^ {2}postgres:\n(?: {4}[^\n]*\n)*? {4}image:\s*(\S+)/m)?.[1];
if (!image) throw new Error('No Compose Postgres image');
const roles = fileURLToPath(new URL('../../../../packages/db/bootstrap/roles.sql', import.meta.url));
const container = await new PostgreSqlContainer(image)
  .withDatabase('invictus_test')
  .withUsername('postgres')
  .withSharedMemorySize(256 * 1024 * 1024)
  .withCommand(['postgres', '-c', 'timescaledb.max_background_workers=0'])
  .withCopyFilesToContainer([{ source: roles, target: '/docker-entrypoint-initdb.d/100_roles.sql' }])
  .start();
async function reference(db) {
  const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
  await startCheckpoint(db, key);
  await takeCheckpoint(db, key);
  const start = await takeCheckpoint(db, key);
  const first = swapAt(POOLS[0], 1800000030, 1, 1n << 96n, 10n);
  const second = swapAt(POOLS[0], 1800000050, 2, 2n << 96n, 20n);
  const point = ({ event }) => ({ block: BigInt(event.block), hash: Buffer.from(event.blockHash.slice(2), 'hex') });
  const directory = new Map([[POOLS[0], { poolId: '1', decimals0: 18, decimals1: 6 }]]);
  const base = { db, chainNo: CHAIN_NO, directory };
  for (const expect of [start.revision, start.revision + 1n])
    await flush({ ...base, expect, tip: point(second), forkBound: 64, output: outputOf([first, second]) });
  await rollback({ ...base, expect: start.revision + 2n, to: point(first) });
}
async function compare(a, b) {
  let differences = 0;
  for (const table of [
    'network.checkpoints',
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
      ).rows.map((r) => JSON.parse(r.row, (k, v, ctx) => (typeof v === 'number' ? ctx.source : v)));
    const [left, right] = await Promise.all([rows(a), rows(b)]);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      for (const key of new Set([...Object.keys(left[i] ?? {}), ...Object.keys(right[i] ?? {})])) {
        if (!isDeepStrictEqual(left[i]?.[key], right[i]?.[key])) {
          console.error(table, i, key);
          differences++;
        }
      }
    }
    console.log(table, left.length, right.length);
  }
  if (differences) throw new Error(`${differences} field differences`);
}
try {
  const refs = [Buffer.from(POOLS[0].slice(2), 'hex')];
  const ts = await createTestDatabase(container.getConnectionUri(), refs);
  try {
    const rust = await createTestDatabase(container.getConnectionUri(), refs);
    try {
      if (ts.url === rust.url) throw new Error('Expected isolated databases');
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
