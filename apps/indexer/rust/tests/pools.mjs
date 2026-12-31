// Pools older than the index, on databases of their own with only the registry seed. Run by tests/pools.rs.
import { execFileSync } from 'node:child_process';
import { createTestDatabase, startPostgres } from '@invictus/db/tests';
import { GenericContainer, Wait } from 'testcontainers';

const cargo = (args, env) => execFileSync('cargo', args, { stdio: 'inherit', env: { ...process.env, ...env } });
const crate = ['--locked', '-p', 'invictus-indexer', '--features', 'live-store'];
const failed = [];

// The workspace run leaves `live-store` off, so the reader's own tests run here.
try {
  cargo(['test', ...crate, '--lib']);
} catch {
  failed.push('library');
}

// Foundry v1.8.7, the image tests/integration/anvil.test.ts uses.
const node = await new GenericContainer(
  'ghcr.io/foundry-rs/foundry@sha256:6fec6dc8249fb0231144b159e4ee1d86e486e3dc8eccb09a25e5e16ce494236b',
)
  .withCommand(['anvil --host 0.0.0.0'])
  .withExposedPorts(8545)
  .withWaitStrategy(Wait.forLogMessage(/Listening on/))
  .start();
try {
  const test = 'evm::getters::tests::contract_answers_only_for_itself';
  cargo(['test', ...crate, '--lib', '--', '--ignored', '--exact', test], {
    INDEXER_TEST_NODE: `${node.getHost()}:${node.getMappedPort(8545)}`,
  });
} catch {
  failed.push('contract_answers_only_for_itself');
} finally {
  await node.stop();
}

const container = await startPostgres();
try {
  for (const name of [
    'eight_swaps',
    'replay',
    'foreign',
    'unresolved',
    'pruned',
    'reorg',
    'reorg_keeps_named_pool',
    'unanswered_beside_pool',
    'unanswered_and_node_failure',
    'unanswered_asked_again',
    'many_unanswered',
    'refusal_in_the_second_half_replays_both_halves',
    'refusal_halts_before_the_cursor_and_a_restart_recovers',
    'refusal::direct_children',
    'refusal::split_children',
    'refusal::failed_reread_preserves_checkpoint',
  ]) {
    const db = await createTestDatabase(container.url);
    try {
      cargo(['run', ...crate, '--bin', 'invictus-indexer', '--', 'seed'], {
        INVICTUS_ENV: 'local',
        DATABASE_URL: db.url,
      });
      const target = name.startsWith('refusal')
        ? ['--lib', '--', '--ignored', '--exact', `rpc::transport::limits::${name}`]
        : ['--test', 'pools', '--', '--ignored', '--exact', `store::${name}`];
      cargo(['test', ...crate, ...target], {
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
