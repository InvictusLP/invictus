import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
LOCK TABLE network.chains IN SHARE ROW EXCLUSIVE MODE NOWAIT;
CREATE TABLE network.audit_work (
  chain_no smallint NOT NULL,
  vm text NOT NULL DEFAULT 'evm' CHECK (vm = 'evm'),
  FOREIGN KEY (chain_no, vm) REFERENCES network.chains (chain_no, vm),
  kind text NOT NULL,
  reason text NOT NULL,
  from_block bigint NOT NULL CHECK (from_block >= 0),
  to_block bigint CHECK (to_block >= from_block),
  block_hash types.bytes32,
  log_index bigint CHECK (log_index BETWEEN 0 AND 4294967295),
  tx_hash types.bytes32,
  emitter bytea CHECK (octet_length(emitter) = 20),
  pool_ref types.address CHECK (octet_length(pool_ref) = 32 OR pool_ref = emitter),
  topic types.bytes32,
  log_count bigint CHECK (log_count > 0),
  retry_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  work_id text GENERATED ALWAYS AS (kind || ':' || CASE
    WHEN kind = 'event' THEN encode(block_hash,'hex') || ':' || log_index::text
    WHEN kind = 'destination' THEN encode(block_hash || tx_hash || emitter || pool_ref || topic,'hex')
    WHEN kind = 'emitter' THEN encode(emitter,'hex')
    WHEN kind = 'disputed' THEN reason || ':' || from_block::text
    ELSE reason || ':' || encode(emitter,'hex') || ':' || coalesce(encode(pool_ref,'hex'),'') ||
         CASE WHEN reason = 'disabled' OR kind = 'backfill' THEN ':' || from_block::text ELSE '' END
  END) STORED,
  PRIMARY KEY (chain_no, work_id),
  CHECK ((kind = 'excluded' AND retry_at IS NULL AND attempts = 0)
      OR (kind <> 'excluded' AND retry_at IS NOT NULL AND isfinite(retry_at))),
  CHECK (to_block IS NOT NULL OR (kind = 'excluded' AND reason = 'disabled')),
  CHECK ((kind IN ('event','destination') AND from_block = to_block
          AND num_nulls(block_hash, tx_hash, emitter, pool_ref, topic) = 0)
      OR (kind NOT IN ('event','destination') AND num_nonnulls(block_hash, tx_hash, topic) = 0)),
  CHECK ((kind = 'event') = (log_index IS NOT NULL)),
  CHECK ((kind IN ('destination','emitter')) = (log_count IS NOT NULL)),
  CHECK (CASE kind
    WHEN 'event' THEN reason IN ('receipt','verification','repair','removal')
    WHEN 'destination' THEN reason = 'moved'
    WHEN 'emitter' THEN reason = 'unanswered' AND emitter IS NOT NULL AND pool_ref IS NULL
    WHEN 'excluded' THEN emitter IS NOT NULL AND (
         (reason = 'foreign' AND pool_ref IS NULL)
      OR (reason = 'unregistered' AND pool_ref IS NOT NULL AND octet_length(pool_ref) = 32)
      OR (reason = 'disabled' AND pool_ref IS NOT NULL))
    WHEN 'backfill' THEN emitter IS NOT NULL AND (
         (reason = 'enabled' AND pool_ref IS NOT NULL)
      OR (reason = 'registered' AND pool_ref IS NOT NULL AND octet_length(pool_ref) = 32)
      OR (reason IN ('answered','policy') AND pool_ref IS NULL))
    WHEN 'disputed' THEN reason IN ('capacity','emitter_limit','legacy','dense')
         AND emitter IS NULL AND pool_ref IS NULL
    ELSE false END)
);
CREATE INDEX audit_work_retry ON network.audit_work(chain_no, retry_at, work_id) WHERE retry_at IS NOT NULL;
COMMENT ON INDEX network.audit_work_retry IS 'Due work in stable retry order per chain';
CREATE INDEX audit_work_height ON network.audit_work(chain_no, from_block);
COMMENT ON INDEX network.audit_work_height IS 'Oldest affected height and fork range per chain';
CREATE UNIQUE INDEX audit_work_disabled ON network.audit_work(chain_no, emitter, pool_ref) WHERE to_block IS NULL;
COMMENT ON INDEX network.audit_work_disabled IS 'One open disable interval per writer-adopted pool';
GRANT SELECT, INSERT, UPDATE, DELETE ON network.audit_work TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
LOCK TABLE network.chains IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE network.checkpoints IN SHARE ROW EXCLUSIVE MODE NOWAIT;
LOCK TABLE network.audit_work IN ACCESS EXCLUSIVE MODE NOWAIT;
WITH affected AS (
  SELECT chain_no, from_block FROM network.audit_work
  UNION ALL
  SELECT chain_no, cursor_block FROM network.checkpoints
  WHERE dataset = 'audit_frontier' AND scope = '' AND cursor_block >= 0
)
INSERT INTO network.checkpoints AS held (chain_no, dataset, scope, cursor_block)
SELECT chain_no, 'audit_held', '', min(from_block) FROM affected GROUP BY chain_no
ON CONFLICT (chain_no,dataset,scope) DO UPDATE SET
  cursor_block = excluded.cursor_block, cursor_hash = NULL,
  revision = held.revision + 1, updated_at = clock_timestamp()
WHERE held.cursor_block < 0 OR held.cursor_block > excluded.cursor_block;
DELETE FROM network.checkpoints WHERE (dataset,scope) IN (('audit_frontier',''),('audit_guard','writer'));
DROP TABLE network.audit_work;
`,
  );
}

export default { up, down } satisfies Migration;
