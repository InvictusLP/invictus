import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@invictus/db/tests';

export async function intake(cluster, binary) {
  const tests = execFileSync(binary, ['--ignored', '--list'], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((line) => line.endsWith(': test'))
    .map((line) => line.slice(0, -6));
  assert.ok(tests.length >= 9, 'expected the intake and fenced enrichment tests');
  const failures = [];
  for (const [i, name] of tests.entries()) {
    const db = await createTestDatabase(cluster);
    try {
      const url = new URL(db.url);
      const database = url.pathname.slice(1);
      assert.match(database, /^t_[0-9a-f]{32}$/);
      const nonce = randomBytes(16).toString('hex');
      const pool = db.pool();
      const {
        rows: [endpoint],
      } = await pool.query(
        `SELECT host(inet_server_addr()) AS server,host(inet_client_addr()) AS client,inet_server_port() AS internal`,
      );
      assert.equal(endpoint.internal, 5432);
      await pool.query(`${i === 0 ? 'CREATE' : 'ALTER'} ROLE marker_fixture_worker LOGIN PASSWORD '${nonce}';
      ALTER DATABASE ${database} SET invictus.marker_fixture_nonce='${nonce}'`);
      try {
        execFileSync(binary, ['--ignored', '--exact', name, '--nocapture'], {
          input: JSON.stringify({
            database,
            nonce,
            port: Number(url.port),
            ...endpoint,
            admin: decodeURIComponent(url.password),
          }),
          stdio: ['pipe', 'inherit', 'inherit'],
          timeout: 60000,
        });
      } catch {
        failures.push(name);
      }
    } finally {
      await db.drop();
    }
  }
  assert.deepEqual(failures, []);
  console.log(`${tests.length} isolated migration-backed intake comparisons passed`);
}
