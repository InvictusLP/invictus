import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Ownership of a chain's tail or a worker loop across processes (indexer.md §10.4). PgBouncer runs in transaction mode
// (ADR-0053), so a session advisory lock would not hold: a holder owns a lease row until it lapses.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE system.indexer_lease (                             -- indexer: kind 'indexer'; worker: its loops
  kind       text CHECK (kind IN ('indexer', 'refresh', 'provider-refresh', 'anti-entropy')),
  scope      text CHECK (char_length(scope) BETWEEN 1 AND 64),  -- the chain slug, or the provider id
  holder     text NOT NULL CHECK (char_length(holder) BETWEEN 1 AND 128),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (kind, scope)                                    -- acquire, renew and release all address one row by it
) WITH (fillfactor = 50);
COMMENT ON TABLE system.indexer_lease IS
  'acquire: INSERT ... ON CONFLICT (kind, scope) DO UPDATE ... WHERE expires_at < now(); renew every 5 s for 15 s';

GRANT SELECT, INSERT, UPDATE ON system.indexer_lease TO indexer, worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE system.indexer_lease;');
}

export default { up, down } satisfies Migration;
