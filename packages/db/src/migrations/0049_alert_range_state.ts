import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Whether a position was in its range the last time a range rule looked, so a rule fires once per crossing and a
// repeat of the same pass fires nothing. One row per rule; the worker is its only writer.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE alert.range_state (                                -- worker; RLS
  rule_id      uuid PRIMARY KEY,
  principal_id uuid NOT NULL,
  in_range     boolean NOT NULL,
  as_of        timestamptz NOT NULL,
  FOREIGN KEY (rule_id, principal_id) REFERENCES alert.rules (id, principal_id)
);

ALTER TABLE alert.range_state ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_all ON alert.range_state TO worker USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON alert.range_state TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE alert.range_state;');
}

export default { up, down } satisfies Migration;
