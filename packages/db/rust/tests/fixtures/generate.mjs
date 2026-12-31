import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import * as queries from '../../../src/index.ts';
import { createTestDatabase, startPostgres } from '../../../tests/index.ts';

const postgres = await startPostgres();
async function seeded() {
  const db = await createTestDatabase(postgres.url);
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
