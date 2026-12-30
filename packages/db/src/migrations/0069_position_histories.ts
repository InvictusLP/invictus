import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The events of a followed position, read from its chain up to a block. They are kept whole because the ledger's fee
// split needs every earlier event of the position, and reading them again costs archive calls.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.position_histories (                       -- worker
  position_id   bigint PRIMARY KEY REFERENCES market.positions,
  through_block bigint NOT NULL DEFAULT 0 CHECK (through_block >= 0), -- no event at or before it is missing
  logs          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(logs) = 'array' AND pg_column_size(logs) <= 8388608),
  revision      bigint,                                        -- of the position, once its history was complete
  attempts      integer NOT NULL DEFAULT 0 CHECK (attempts >= 0), -- reads since the last that succeeded
  due_at        timestamptz NOT NULL                           -- no read before it; moved ahead while one runs
);
GRANT SELECT, INSERT, UPDATE ON market.position_histories TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.position_histories;');
}

export default { up, down } satisfies Migration;
