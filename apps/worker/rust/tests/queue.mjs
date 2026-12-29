// Use the same gate as cargo test. Build first so a container never waits for compilation.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createTestDatabase, startPostgres } from '@invictus/db/tests';

const build = spawnSync(
  'cargo',
  [
    'test',
    '--locked',
    '-p',
    'invictus-rust-worker',
    '--all-features',
    '--test',
    'queue',
    '--no-run',
    '--message-format=json-render-diagnostics',
  ],
  { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
);
if (build.status !== 0) throw new Error('queue test build failed');
const binary = build.stdout
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .find((msg) => msg.target?.name === 'queue' && msg.executable)?.executable;
if (!binary) throw new Error('queue test binary missing');
const cluster = await startPostgres();
try {
  const db = await createTestDatabase(cluster.url);
  try {
    const url = new URL(db.url);
    const name = url.pathname.slice(1);
    if (!/^t_[0-9a-f]{32}$/.test(name) || !['127.0.0.1', 'localhost'].includes(url.hostname))
      throw new Error('expected isolated local database');
    const nonce = randomBytes(16).toString('hex');
    await db.pool().query(`
      CREATE ROLE queue_fixture_worker LOGIN IN ROLE worker PASSWORD '${nonce}';
      ALTER ROLE queue_fixture_worker SET invictus.test_instance = '${name}';
      REVOKE UPDATE ON system.outbox FROM worker;
      UPDATE worker_job.control SET owner='rust';
      CREATE TABLE worker_job.effects (key text PRIMARY KEY);
      GRANT SELECT, INSERT ON worker_job.effects TO queue_fixture_worker;`);
    const result = spawnSync(binary, ['--ignored', '--nocapture'], {
      input: JSON.stringify([name, Number(url.port), nonce]),
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30000,
    });
    if (result.status !== 0) throw new Error('queue test failed');
  } finally {
    await db.drop();
  }
} finally {
  await cluster.stop();
}
