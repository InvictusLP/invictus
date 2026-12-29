import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Leave legacy dispatch running until the operator has drained BullMQ and revoked its outbox update grant.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE SCHEMA worker_job;
CREATE TABLE worker_job.control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  lock_marker smallint NOT NULL DEFAULT 0 CHECK (lock_marker = 0),
  owner text NOT NULL CHECK (owner IN ('legacy', 'rust'))
);
INSERT INTO worker_job.control(owner) VALUES ('legacy');

-- A separate dispatcher can read only its two policies after an operator grants column access.
CREATE VIEW worker_job.dispatch_settings WITH (security_barrier=true) AS
  SELECT key,value FROM system.settings WHERE key IN ('worker.outbox','worker.lease');

CREATE TABLE worker_job.jobs (
  kind text NOT NULL CHECK (kind IN (
    'refresh','provider-refresh','token-metadata','pool-fee','enrich','pool-history','candle-repair',
    'wallet-backfill','operation-status','anti-entropy','fx','sanctions','attention-trim','discover',
    'idempotency-purge','position-valuation','warm-up','alert-range','alert-account','alert-digest','outbox-dispatch'
  )),
  key text NOT NULL CHECK (octet_length(key) BETWEEN 1 AND 512),
  outbox_id bigint UNIQUE CHECK (outbox_id > 0),
  payload text NOT NULL CHECK (octet_length(payload) <= 16384 AND payload IS JSON OBJECT WITH UNIQUE KEYS),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','leased','done','dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer GENERATED ALWAYS AS
    (CASE WHEN kind IN ('enrich','wallet-backfill','fx','sanctions','idempotency-purge') THEN 5
          WHEN kind IN ('pool-history','candle-repair') THEN 3 ELSE 1 END) STORED,
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner uuid,
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  last_error text CHECK (last_error IN ('provider_failure','lease_expired','storage','timeout','invalid_payload')),
  terminal_code text CHECK (terminal_code IN (
    'intentional_noop','corrupt_job','final_lease_expired','provider_failure','storage','timeout','invalid_payload'
  )),
  finished_at timestamptz,
  PRIMARY KEY(kind,key),
  CHECK ((kind IN ('enrich','wallet-backfill')) = (outbox_id IS NOT NULL)),
  CHECK (attempts <= max_attempts),
  CHECK ((state = 'leased') = (lease_until IS NOT NULL)),
  CHECK ((state = 'leased') = (lease_owner IS NOT NULL)),
  CHECK (state <> 'leased' OR (attempts > 0 AND fence > 0)),
  CHECK ((state IN ('done','dead')) = (finished_at IS NOT NULL)),
  CHECK (state <> 'dead' OR terminal_code IS NOT NULL),
  CHECK (state IN ('done','dead') OR terminal_code IS NULL)
);
-- Reserve the next ready job by role. Reclaim expired leases in expiry order.
CREATE INDEX worker_jobs_due_idx ON worker_job.jobs(kind,due_at,key) WHERE state='queued';
CREATE INDEX worker_jobs_expiry_idx ON worker_job.jobs(kind,lease_until,key) WHERE state='leased';
-- Sweep completed and failed jobs independently under worker.queue_retention.
CREATE INDEX worker_jobs_retention_idx ON worker_job.jobs(kind,state,finished_at,key) WHERE finished_at IS NOT NULL;

-- One period per recurring role and scope survives even an immediate sweep of finished work.
CREATE TABLE worker_job.periods (
  kind text NOT NULL CHECK (kind IN (
    'refresh','provider-refresh','token-metadata','pool-fee','anti-entropy','fx','sanctions','attention-trim',
    'discover','idempotency-purge','position-valuation','warm-up','alert-range','alert-account','alert-digest','outbox-dispatch'
  )),
  scope text NOT NULL CHECK (octet_length(scope) <= 64),
  last_period bigint NOT NULL CHECK (last_period BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(kind,scope)
);
GRANT SELECT, INSERT, UPDATE (last_period) ON worker_job.periods TO worker;

CREATE TABLE worker_job.rejected (
  outbox_id bigint PRIMARY KEY CHECK (outbox_id > 0),
  code text NOT NULL CHECK (code IN ('payload_too_large','invalid_event','topic_mismatch')),
  rejected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- The worker may remove only terminal rows past retention. A sweep holds at most one page of row locks.
CREATE FUNCTION worker_job.sweep(job_kind text, batch integer) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $sweep$
  WITH policy AS (
    SELECT coalesce((value->>'completed_s')::integer,86400) AS completed_s,
           coalesce((value->>'completed_max')::integer,10000) AS completed_max,
           coalesce((value->>'failed_s')::integer,604800) AS failed_s
    FROM (SELECT (SELECT value FROM system.settings WHERE key='worker.queue_retention') AS value) settings
  ), cutoff AS MATERIALIZED (
    SELECT d.finished_at,d.key FROM worker_job.jobs d
    WHERE d.kind=job_kind AND d.state='done' AND d.finished_at IS NOT NULL
    ORDER BY d.finished_at DESC,d.key DESC
    OFFSET (SELECT completed_max FROM policy WHERE completed_max BETWEEN 0 AND 1000000) LIMIT 1
  ), expired AS (
    SELECT j.kind,j.key FROM worker_job.jobs j CROSS JOIN policy p
    WHERE j.kind=job_kind AND j.finished_at IS NOT NULL AND p.completed_s BETWEEN 1 AND 31536000
      AND p.failed_s BETWEEN 1 AND 31536000 AND p.completed_max BETWEEN 0 AND 1000000
      AND ((j.state='dead' AND j.finished_at < now()-make_interval(secs=>p.failed_s))
        OR (j.state='done' AND (j.finished_at < now()-make_interval(secs=>p.completed_s)
          OR (j.finished_at,j.key) <= (SELECT finished_at,key FROM cutoff))))
    ORDER BY j.finished_at,j.key LIMIT CASE WHEN batch BETWEEN 1 AND 1000 THEN batch ELSE 0 END
    FOR UPDATE OF j SKIP LOCKED
  ), removed AS (
    DELETE FROM worker_job.jobs j USING expired e WHERE (j.kind,j.key)=(e.kind,e.key) RETURNING 1
  )
  SELECT count(*) FROM removed
$sweep$;
REVOKE ALL ON FUNCTION worker_job.sweep(text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION worker_job.sweep(text,integer) TO worker;
GRANT USAGE ON SCHEMA worker_job TO worker, console;
-- The console counts jobs and measures backlog age. It has no per-job detail or write action.
GRANT SELECT (kind,state,due_at) ON worker_job.jobs TO console;
GRANT SELECT (singleton,owner), UPDATE (lock_marker) ON worker_job.control TO worker;
GRANT SELECT, INSERT (kind,key,outbox_id,payload,state,terminal_code,finished_at,due_at),
  UPDATE (state,attempts,due_at,lease_owner,lease_until,fence,last_error,terminal_code,finished_at)
  ON worker_job.jobs TO worker;
GRANT SELECT (outbox_id,code), INSERT (outbox_id,code) ON worker_job.rejected TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP VIEW worker_job.dispatch_settings;
DROP FUNCTION worker_job.sweep(text,integer);
DROP TABLE worker_job.periods, worker_job.rejected, worker_job.jobs, worker_job.control;
DROP SCHEMA worker_job;
`,
  );
}

export default { up, down } satisfies Migration;
