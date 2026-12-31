// Only the isolated Rust cluster mounts these files. Passwords enter through bound parameters.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const read = (path) => readFileSync(path, 'utf8').trim();
const url = 'postgres://postgres@postgres:5432/invictus';
const env = {
  DATABASE_URL: url,
  PGPASSWORD: read('/admin/password'),
  NODE_EXTRA_CA_CERTS: '/admin/ca.pem',
  PGSSLMODE: 'verify-full',
};
const migration = spawnSync(process.execPath, ['src/migrate.ts'], { env, stdio: 'inherit' });
if (migration.status !== 0) throw new Error('Migration failed');

const db = new pg.Client({
  host: 'postgres',
  user: 'postgres',
  database: 'invictus',
  password: env.PGPASSWORD,
  ssl: { ca: read('/admin/ca.pem'), rejectUnauthorized: true },
});
await db.connect();
try {
  await db.query('BEGIN');
  // Use local parameters in the DO block. Disable statement and parameter logging even on errors.
  await db.query(`SET LOCAL log_statement = 'none';
    SET LOCAL log_min_error_statement = 'panic';
    SET LOCAL log_parameter_max_length_on_error = 0;
    SET LOCAL password_encryption = 'scram-sha-256'`);
  for (const [role, file] of Object.entries({
    readonly: '/api/password',
    api: '/api/second',
    local_queue: '/queue/password',
    local_history: '/history/password',
    local_dispatch: '/dispatch/password',
    local_console: '/console/password',
    indexer: '/indexer/password',
  })) {
    await db.query("SELECT set_config('bootstrap.login',$1,true),set_config('bootstrap.secret',$2,true)", [
      role,
      read(file),
    ]);
    await db.query(`DO $$ DECLARE login text := current_setting('bootstrap.login');
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=login) THEN
          EXECUTE format('CREATE ROLE %I', login);
        END IF;
        EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L',login,current_setting('bootstrap.secret'));
      END $$`);
  }
  // A new, isolated cluster has no legacy queue to drain. Only dispatch owns the outbox marker.
  await db.query(`
    -- Extension metadata (pg_stat_statements, TimescaleDB's catalog and its sequences) is readable by PUBLIC.
    -- The dispatcher's column allowlist admits no such inherited table privileges.
    DO $$ DECLARE relation regclass;
    BEGIN
      FOR relation IN
        SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE left(n.nspname,3) <> 'pg_' AND n.nspname <> 'information_schema'
          AND c.relkind IN ('r','p','v','m','f','S')
          AND EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=0 AND privilege_type='SELECT')
      LOOP
        EXECUTE format('REVOKE SELECT ON TABLE %s FROM PUBLIC', relation);
      END LOOP;
    END $$;
    GRANT worker TO local_queue, local_history;
    REVOKE UPDATE ON system.outbox FROM worker;
    GRANT USAGE ON SCHEMA types,system,worker_job TO local_dispatch;
    GRANT SELECT(id,topic,payload,dispatched_at),UPDATE(dispatched_at) ON system.outbox TO local_dispatch;
    GRANT SELECT(key,value) ON worker_job.dispatch_settings TO local_dispatch;
    GRANT SELECT(singleton,owner),UPDATE(lock_marker) ON worker_job.control TO local_dispatch;
    GRANT SELECT(kind,key,outbox_id,payload,state,terminal_code),
          INSERT(kind,key,outbox_id,payload,state,terminal_code,finished_at) ON worker_job.jobs TO local_dispatch;
    GRANT SELECT(outbox_id,code),INSERT(outbox_id,code) ON worker_job.rejected TO local_dispatch;
    UPDATE worker_job.control SET owner='rust' WHERE singleton AND owner='legacy';
    ALTER ROLE local_console SET default_transaction_read_only = on;
    COMMIT`);
} catch {
  throw new Error('Local database login setup failed');
} finally {
  await db.end();
}
