// Pools older than the index, on databases of their own with only the registry seed. Run by tests/pools.rs.
import { execFileSync } from 'node:child_process';
import { createTestDatabase, startPostgres } from '@invictus/db/tests';

const cargo = (args, env) => execFileSync('cargo', args, { stdio: 'inherit', env: { ...process.env, ...env } });
const crate = ['--locked', '-p', 'invictus-indexer', '--features', 'live-store'];
const failed = [];
const container = await startPostgres();
try {
  for (const name of ['eight_swaps', 'replay', 'foreign', 'unresolved', 'pruned', 'reorg', 'reorg_keeps_named_pool']) {
    const db = await createTestDatabase(container.url);
    try {
      cargo(['run', ...crate, '--bin', 'invictus-indexer', '--', 'seed'], {
        INVICTUS_ENV: 'local',
        DATABASE_URL: db.url,
      });
      cargo(['test', ...crate, '--test', 'pools', '--', '--ignored', '--exact', `store::${name}`], {
        INDEXER_TEST_CONTAINER: db.url,
      });
    } catch {
      failed.push(name);
    } finally {
      await db.drop();
    }
  }
} finally {
  await container.stop();
}
if (failed.length > 0) throw Error(`Failed: ${failed.join(', ')}`);
