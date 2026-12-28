import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import * as queries from '../../../src/index.ts';
import { createTestDatabase } from '../../../tests/index.ts';

// The checkout may be mode 0600. Give the in-container PostgreSQL user read access to this copy.
const compose = readFileSync(new URL('../../../../../infra/compose/compose-base.yaml', import.meta.url), 'utf8');
const image = /^ {2}postgres:\n(?: {4}.*\n|\n)*? {4}image: (\S+)/m.exec(compose)?.[1];
if (!image) throw new Error('Missing Compose postgres image');
const postgres = await new PostgreSqlContainer(image)
  .withDatabase('invictus_test')
  .withUsername('postgres')
  .withSharedMemorySize(256 * 1024 * 1024)
  .withCommand(['postgres', '-c', 'timescaledb.max_background_workers=0'])
  .withCopyContentToContainer([
    {
      content: readFileSync(new URL('../../../bootstrap/roles.sql', import.meta.url)),
      mode: 0o644,
      target: '/docker-entrypoint-initdb.d/100_roles.sql',
    },
  ])
  .start();
async function seeded() {
  const db = await createTestDatabase(postgres.getConnectionUri());
  await db.pool().query(readFileSync(new URL('./seed.sql', import.meta.url), 'utf8'));
  return db;
}
try {
  const ts = await seeded();
  const worker = ts.as('worker');
  const ids = ['1', '2', '99'];
  const expected = {
    targets: await queries.readPoolTargets(worker, ids),
    uncovered: await queries.readUncoveredPools(worker, ids),
    empty: await queries.readPoolTargets(worker, []),
    chains: await queries.readEnabledChains(worker),
  };
  const file = new URL('./vectors.json', import.meta.url);
  if (process.argv.includes('--write')) writeFileSync(file, JSON.stringify(expected));
  else {
    assert.deepEqual(expected, JSON.parse(readFileSync(file, 'utf8')));
    const rust = await seeded();
    process.stdout.write(rust.url + '\n');
    process.stdin.resume();
    await once(process.stdin, 'end');
    await rust.drop();
  }
  await ts.drop();
} finally {
  await postgres.stop();
}
