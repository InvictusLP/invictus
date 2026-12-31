-- Run once per cluster, as a superuser, before the first migration. Roles per component, each
-- with its timeouts; none is a superuser or bypasses row-level security. The app roles are NOLOGIN here: in production
-- each gets LOGIN and its password from the secret store. `migrator` owns every object the migrations create.
\set ON_ERROR_STOP on
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['migrator', 'api', 'worker', 'indexer', 'console', 'readonly', 'signer'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION', r);
    END IF;
  END LOOP; END $$;
-- TimescaleDB runs compression and retention jobs as the hypertable's owner, which must be able to log in.
ALTER ROLE migrator LOGIN;

-- The app roles answer users: short statements, short locks, no idle transaction holding a pool slot.
ALTER ROLE api      SET statement_timeout = '5s';
ALTER ROLE api      SET lock_timeout = '2s';
ALTER ROLE api      SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE indexer  SET statement_timeout = '30s';
ALTER ROLE indexer  SET lock_timeout = '5s';
ALTER ROLE indexer  SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE worker   SET statement_timeout = '60s';
ALTER ROLE worker   SET lock_timeout = '5s';
ALTER ROLE worker   SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE signer   SET statement_timeout = '30s';
ALTER ROLE signer   SET lock_timeout = '5s';
ALTER ROLE signer   SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE console  SET statement_timeout = '15s';
ALTER ROLE console  SET lock_timeout = '5s';
ALTER ROLE console  SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE readonly SET statement_timeout = '30s';
ALTER ROLE readonly SET default_transaction_read_only = on;
-- A migration waits briefly for a lock, then fails rather than queueing traffic behind it.
ALTER ROLE migrator SET lock_timeout = '10s';

-- The database the migrations run in: migrator creates its schemas there.
DO $$ BEGIN EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO migrator', current_database()); END $$;

-- No role makes temporary tables: the Rust api refuses a reader that could write anything.
DO $$ BEGIN EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()); END $$;

-- The statement statistics of infra/runbooks/measure.md. The library is preloaded by infra/compose/compose-base.yaml.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
