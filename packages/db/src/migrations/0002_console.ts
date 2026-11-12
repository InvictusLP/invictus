import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Maintainers, their passkeys and sessions: not user accounts, on an origin of their own, with passkeys only.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE console.maintainers (                              -- the first from configuration
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  login         text NOT NULL UNIQUE CHECK (login = lower(login) AND char_length(login) BETWEEN 3 AND 254),
  role          text NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'operator', 'admin')),
  added_by      uuid REFERENCES console.maintainers,
  added_at      timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz
);

CREATE TABLE console.passkeys (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  maintainer_id uuid NOT NULL REFERENCES console.maintainers,
  credential_id bytea NOT NULL UNIQUE,
  public_key    bytea NOT NULL,
  sign_count    bigint NOT NULL DEFAULT 0,
  added_at      timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz
);
CREATE INDEX ON console.passkeys (maintainer_id);

CREATE TABLE console.sessions (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  maintainer_id  uuid NOT NULL REFERENCES console.maintainers,
  token_hash     bytea NOT NULL UNIQUE,                         -- sha256 of the cookie's secret, never the secret
  device_hash    bytea NOT NULL,                                -- what the session was opened from; another device is refused
  started_at     timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz
);
CREATE INDEX ON console.sessions (maintainer_id, started_at DESC);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE console.sessions, console.passkeys, console.maintainers;');
}

export default { up, down } satisfies Migration;
