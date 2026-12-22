CREATE ROLE worker NOLOGIN NOINHERIT;
CREATE ROLE marker_fixture_worker LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA types;
CREATE SCHEMA system;
CREATE DOMAIN types.payload AS jsonb CHECK (jsonb_typeof(VALUE) = 'object' AND pg_column_size(VALUE) <= 262144);
CREATE TABLE system.outbox (                                    -- every writer, in the same transaction
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic         text NOT NULL,
  key           text NOT NULL,                                -- the job id is derived from it
  payload       types.payload NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX ON system.outbox (id) WHERE dispatched_at IS NULL;
ALTER TABLE system.outbox ADD COLUMN trace text;
ALTER TABLE system.outbox ADD CONSTRAINT outbox_trace_w3c
  CHECK (trace ~ '^00-(?!0{32}-)[0-9a-f]{32}-(?!0{16}-)[0-9a-f]{16}-[0-9a-f]{2}$') NOT VALID;
ALTER TABLE system.outbox VALIDATE CONSTRAINT outbox_trace_w3c;
-- Candidate DDL. Migration owner runs separately from the worker. Integration test uses this exact DDL.
CREATE SCHEMA worker_job;
CREATE TABLE worker_job.control (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    lock_marker smallint NOT NULL DEFAULT 0 CHECK (lock_marker = 0),
    owner text NOT NULL CHECK (owner IN ('legacy', 'rust'))
);
INSERT INTO worker_job.control(owner) VALUES ('legacy');

CREATE TABLE worker_job.jobs (
    kind text NOT NULL CHECK (kind IN ('enrich','wallet-backfill')),
    key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 64),
    outbox_id bigint NOT NULL UNIQUE,
    payload text NOT NULL CHECK (octet_length(payload) <= 16384),
    state text NOT NULL CHECK (state IN ('queued','leased','done','dead')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_until timestamptz,
    terminal_code text,
    PRIMARY KEY(kind, key),
    CHECK ((state = 'leased') = (lease_until IS NOT NULL))
);
CREATE INDEX worker_jobs_due_idx ON worker_job.jobs(kind,due_at,outbox_id) WHERE state='queued';
CREATE INDEX worker_jobs_expiry_idx ON worker_job.jobs(kind,lease_until,outbox_id) WHERE state='leased';

-- Keep only the source ID and safe code here. Payload already lives in the restricted original outbox.
CREATE TABLE worker_job.rejected (
    outbox_id bigint PRIMARY KEY,
    code text NOT NULL CHECK (code IN ('payload_too_large','invalid_event','topic_mismatch')),
    rejected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

GRANT USAGE ON SCHEMA types,system,worker_job TO marker_fixture_worker;
GRANT SELECT (id,topic,payload,dispatched_at), UPDATE (dispatched_at)
  ON system.outbox TO marker_fixture_worker;
GRANT SELECT (singleton,owner), UPDATE (lock_marker) ON worker_job.control TO marker_fixture_worker;
GRANT SELECT (kind,key), INSERT ON worker_job.jobs TO marker_fixture_worker;
GRANT USAGE ON SCHEMA system TO worker;
GRANT SELECT (outbox_id), INSERT ON worker_job.rejected TO marker_fixture_worker;
GRANT SELECT (outbox_id,payload,state,terminal_code) ON worker_job.jobs TO marker_fixture_worker;
GRANT SELECT (code) ON worker_job.rejected TO marker_fixture_worker;
