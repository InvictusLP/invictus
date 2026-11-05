import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0025 added the constraints. The migrator commits 0025 before this scan.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    'ALTER TABLE market.pool_depth VALIDATE CONSTRAINT pool_depth_state, VALIDATE CONSTRAINT pool_depth_unavailable;',
  );
}

// Validation is not undone: the constraints stay, as 0025 left them.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
