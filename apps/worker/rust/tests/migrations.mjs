// Run under the Docker gate. The URL always belongs to this test's disposable cluster.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMigrator } from '@invictus/db';
import { createTestDatabase } from '@invictus/db/tests';
import { JOBS } from '@invictus/schemas/internal';

export async function compare(urlOfCluster) {
  const database = await createTestDatabase(urlOfCluster);
  const client = await database.pool({ max: 1 }).connect();
  try {
    const migrator = createMigrator(database.owner);
    const sql = (text, params) => client.query(text, params);
    // The one before `worker_job`, by name: newer ones follow it.
    const down = await migrator.migrateTo('0063_console_telegram_links_read');
    if (down.error) throw down.error;
    assert.equal((await sql("SELECT to_regnamespace('worker_job') AS name")).rows[0].name, null);
    const up = await migrator.migrateToLatest();
    if (up.error) throw up.error;
    await sql('SET ROLE worker');
    assert.deepEqual((await sql('SELECT owner FROM worker_job.control')).rows, [{ owner: 'legacy' }]);
    await assert.rejects(sql("UPDATE worker_job.control SET owner='rust'"), { code: '42501' });
    for (const [kind, contract] of Object.entries(JOBS)) {
      const source = kind === 'enrich' ? '1' : kind === 'wallet-backfill' ? '2' : null;
      const insert = () =>
        sql(
          `INSERT INTO worker_job.jobs(kind,key,payload,outbox_id)
        VALUES ($1,'test','{}',$2) ON CONFLICT(kind,key) DO NOTHING RETURNING max_attempts`,
          [kind, source],
        );
      const first = await insert();
      assert.equal(first.rows[0].max_attempts, kind === 'operation-status' ? 1 : contract.attempts);
      assert.equal((await insert()).rowCount, 0);
    }
    await assert.rejects(sql("UPDATE worker_job.jobs SET state='leased' WHERE kind='fx'"), { code: '23514' });
    await assert.rejects(sql("UPDATE worker_job.jobs SET last_error='arbitrary detail' WHERE kind='fx'"), {
      code: '23514',
    });
    await assert.rejects(sql("UPDATE worker_job.jobs SET payload='{}'"), { code: '42501' });
    await assert.rejects(sql('DELETE FROM worker_job.jobs'), { code: '42501' });
    assert.equal((await sql('SELECT current_user AS role')).rows[0].role, 'worker');
    const claim = readFileSync(new URL('../src/intake/queue/claim.sql', import.meta.url), 'utf8');
    const take = async () => (await sql(claim, ['pool-history', 60000, null])).rows[0];
    const old = await take();
    assert.equal(old.fence, '1');
    assert.equal(await take(), undefined);
    await sql("UPDATE worker_job.jobs SET lease_until=now() WHERE kind='pool-history'");
    const next = await take();
    assert.equal(next.fence, '2');
    assert.notEqual(old.lease_owner, next.lease_owner);
    await sql("UPDATE worker_job.jobs SET lease_until=now(),attempts=3 WHERE kind='pool-history'");
    assert.equal((await take()).state, 'dead');
    assert.equal(await take(), undefined);
    await sql("UPDATE worker_job.jobs SET state='done',finished_at=now()-interval '25 hours' WHERE kind='fx'");
    await sql(
      "UPDATE worker_job.jobs SET state='dead',terminal_code='timeout',finished_at=now()-interval '25 hours' WHERE kind='refresh'",
    );
    const sweep = async (kind) => (await sql('SELECT worker_job.sweep($1, 1) AS n', [kind])).rows[0].n;
    assert.equal(await sweep('fx'), '1');
    assert.equal(await sweep('fx'), '0');
    assert.equal(await sweep('refresh'), '0');
    await sql('RESET ROLE');
    await sql(`INSERT INTO system.settings(key,value)
      VALUES ('worker.queue_retention','{"completed_s":86400,"completed_max":10000,"failed_s":3600}')`);
    await sql('SET ROLE worker');
    assert.equal(await sweep('refresh'), '1');
    assert.equal(await sweep('enrich'), '0');
    await sql('RESET ROLE');
    await sql('SET ROLE console');
    const counts = await sql(`SELECT kind,state,min(due_at) AS oldest,count(*) AS n
      FROM worker_job.jobs GROUP BY kind,state`);
    assert.ok(counts.rows.some((row) => row.kind === 'enrich' && row.n === '1' && row.oldest instanceof Date));
    for (const column of ['payload', 'key', 'last_error', 'outbox_id', 'lease_owner']) {
      await assert.rejects(sql(`SELECT ${column} FROM worker_job.jobs`), { code: '42501' });
    }
    await assert.rejects(sql("UPDATE worker_job.jobs SET state='queued'"), { code: '42501' });
    await assert.rejects(sql("DELETE FROM worker_job.jobs WHERE kind='enrich'"), { code: '42501' });
    await assert.rejects(sql("SELECT worker_job.sweep('enrich', 1)"), { code: '42501' });
    await sql('RESET ROLE');
    console.log('Migration 0064 up/down/up, job kinds, retry limits, grants and uniqueness passed');
  } finally {
    client.release();
    await database.drop();
  }
}
