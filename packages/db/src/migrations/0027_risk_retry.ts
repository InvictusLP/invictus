import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A provider that failed for a token (a limit, a refusal, a server error) is asked again later, a finite number of
// times: the worker counts the attempts and sets when the next one is due. A row that is read, or whose attempts ran
// out, has no `retry_at`. A column with a constant default does not rewrite the table; the check is added NOT VALID
// and checked against the existing rows by the next migration.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE asset.risks
  ADD COLUMN attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN retry_at timestamptz,                              -- worker; read by the provider pass with checked_at
  ADD CONSTRAINT risks_attempts_nonnegative CHECK (attempts >= 0) NOT VALID;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'ALTER TABLE asset.risks DROP COLUMN retry_at, DROP COLUMN attempts;');
}

export default { up, down } satisfies Migration;
