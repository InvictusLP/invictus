import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Sanctions screening; the outbox, processed events, queue epoch, idempotency keys, webhooks, contract
// checks, settings and announcements; the hash-chained audit log,
// a monthly-chunked hypertable kept two years, with IP addresses apart for 90 days.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    String.raw`
CREATE TABLE compliance.sanctioned_addresses (                  -- worker; daily from OFAC's SDN list
  vm           text CHECK (vm IN ('evm', 'svm')),
  address      types.address,
  list_entry   text NOT NULL,
  listed_on    date,
  refreshed_at timestamptz NOT NULL,
  PRIMARY KEY (vm, address)
);

CREATE TABLE compliance.screenings (                            -- api, worker; append-only
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  vm         text NOT NULL CHECK (vm IN ('evm', 'svm')),
  address    types.address NOT NULL,
  purpose    text NOT NULL CHECK (purpose IN ('link', 'import', 'recipient', 'periodic')),
  matched    boolean NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON compliance.screenings
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE compliance.suspensions (                           -- worker opens, console decides
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  reason       text NOT NULL,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  decision     text CHECK (decision IN ('lifted', 'upheld')),
  decided_by   uuid REFERENCES console.maintainers,
  decided_at   timestamptz,
  CHECK (num_nulls(decision, decided_by, decided_at) IN (0, 3))
);
CREATE INDEX ON compliance.suspensions (principal_id);

CREATE TABLE system.outbox (                                    -- every writer, in the same transaction
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic         text NOT NULL,
  key           text NOT NULL,                                -- the job id is derived from it
  payload       types.payload NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX ON system.outbox (id) WHERE dispatched_at IS NULL;

CREATE TABLE system.processed_events (
  consumer     text,
  event_id     bigint,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

CREATE TABLE system.queue_epoch (                               -- One row
  one        boolean PRIMARY KEY DEFAULT true CHECK (one),
  epoch      uuid NOT NULL,
  written_at timestamptz NOT NULL
);

CREATE TABLE system.idempotency_keys (                          -- api; RLS; every write by any caller
  principal_id    uuid REFERENCES users.principals,
  key             text CHECK (key ~ '^[\x21-\x7e]{8,128}$'),
  route           text NOT NULL,                              -- method and route template
  request_hash    types.bytes32 NOT NULL,                     -- of route and body: another body is refused
  resource        text NOT NULL,                              -- what the first call made: operations/<id>
  response_status smallint NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (principal_id, key)
);

CREATE TABLE system.inbound_webhooks (                          -- api; a webhook is applied once
  provider     text,
  event_id     text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE system.checks (                                    -- worker; append-only
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deployment_id integer NOT NULL REFERENCES dex.deployments,
  name          text NOT NULL,                                -- pool_state, position.liquidity, swaps.window
  at_block      bigint NOT NULL,
  checked       integer NOT NULL,
  mismatches    integer NOT NULL,
  checked_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE system.check_mismatches (                          -- worker; append-only
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_id bigint NOT NULL REFERENCES system.checks,
  subject  text NOT NULL,
  field    text NOT NULL,
  stored   text,
  onchain  text
);
CREATE INDEX ON system.check_mismatches (check_id);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON system.checks
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON system.check_mismatches
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE system.settings (                                  -- console, audited; processes reload on a new revision
  key        text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  value      types.doc NOT NULL,                              -- validated by its zod schema in config
  revision   bigint NOT NULL DEFAULT 0,
  updated_by uuid REFERENCES console.maintainers,             -- NULL for a value seeded by migration
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE system.settings_history (                          -- console; every value a setting took, to read and roll back
  key         text NOT NULL,
  revision    bigint NOT NULL,
  value       types.doc NOT NULL,
  changed_by  uuid NOT NULL REFERENCES console.maintainers,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  reason      text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  rollback_of bigint,                                         -- the revision whose value this one restored
  PRIMARY KEY (key, revision)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON system.settings_history
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE content.announcements (                             -- console; what's new, per release
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id       text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  release_version text NOT NULL CHECK (char_length(release_version) <= 32),
  published_at    timestamptz                                 -- NULL: a draft
);

CREATE TABLE content.announcement_slides (                       -- console; URLs are checked against the asset origin
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  announcement_id uuid NOT NULL REFERENCES content.announcements,
  seq             smallint NOT NULL CHECK (seq >= 0),
  title           text NOT NULL CHECK (char_length(title) <= 120),
  body            text NOT NULL CHECK (char_length(body) <= 2000),
  media_kind      text CHECK (media_kind IN ('image', 'video')),
  media_url       text CHECK (media_url ~ '^https://'),
  poster_url      text CHECK (poster_url ~ '^https://'),
  alt             text CHECK (char_length(alt) <= 200),
  link_label      text CHECK (char_length(link_label) <= 40),
  link_url        text CHECK (link_url ~ '^(https://|/)'),
  UNIQUE (announcement_id, seq),
  CHECK ((media_kind IS NULL) = (media_url IS NULL)),
  CHECK (media_url IS NULL OR alt IS NOT NULL),
  CHECK ((link_label IS NULL) = (link_url IS NULL))
);

CREATE TABLE content.banners (                                   -- console
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id  text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  level      text NOT NULL CHECK (level IN ('info', 'warning', 'critical')),
  message    text NOT NULL CHECK (char_length(message) <= 280),
  link_label text CHECK (char_length(link_label) <= 40),
  link_url   text CHECK (link_url ~ '^(https://|/)'),
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz,
  CHECK (ends_at IS NULL OR starts_at < ends_at),
  CHECK ((link_label IS NULL) = (link_url IS NULL))
);

CREATE TABLE audit.log (                                        -- api, console, worker insert only; append-only
  id         bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('principal', 'grant', 'maintainer', 'system')),
  actor_id   uuid,                                            -- a grant is logged with its principal in details
  action     text NOT NULL,
  subject    text,
  details    types.doc NOT NULL DEFAULT '{}',
  prev_hash  types.bytes32 NOT NULL,
  hash       types.bytes32 NOT NULL,
  PRIMARY KEY (id, occurred_at)
);
SELECT create_hypertable('audit.log', by_range('occurred_at', interval '1 month'));
SELECT add_retention_policy('audit.log', interval '2 years');
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON audit.log
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE audit.ips (                                        -- 90 days
  audit_id bigint PRIMARY KEY,
  ip       inet NOT NULL,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX ON audit.ips (recorded_at);

CREATE TABLE audit.erasures (                                   -- re-applied after a restore
  principal_id uuid PRIMARY KEY,
  erased_at    timestamptz NOT NULL
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE audit.erasures, audit.ips;
DROP TABLE audit.log;
DROP TABLE content.banners, content.announcement_slides, content.announcements, system.settings_history, system.settings,
  system.check_mismatches, system.checks, system.inbound_webhooks, system.idempotency_keys, system.queue_epoch,
  system.processed_events, system.outbox;
DROP TABLE compliance.suspensions, compliance.screenings, compliance.sanctioned_addresses;
`,
  );
}

export default { up, down } satisfies Migration;
