import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// An event the indexer could not decode (an ABI version it does not know) is kept with its reason and payload, and the
// batch goes on (indexer.md §11). Chain data is untrusted: the payload is bounded.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE network.quarantine (                               -- indexer
  chain_no           smallint REFERENCES network.chains,
  key                text CHECK (char_length(key) BETWEEN 1 AND 200),  -- the event's identity; a retry finds its row
  reason             text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  raw                types.payload NOT NULL,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  receipt_confirmed  boolean NOT NULL DEFAULT false,          -- the transaction's receipt carries the event
  PRIMARY KEY (chain_no, key)
);
-- The console lists the newest quarantined events, and a purge drops the oldest.
CREATE INDEX ON network.quarantine (first_seen_at);

-- Raw payloads are for the indexer that wrote them and for maintainers; no other role reads them.
GRANT SELECT, INSERT, UPDATE ON network.quarantine TO indexer;
GRANT SELECT ON network.quarantine TO console;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE network.quarantine;');
}

export default { up, down } satisfies Migration;
