import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Checks the rows that existed before 0029 replaced the foreign keys. Alone it blocks no write; in one run with 0029
// the runner's single transaction keeps 0029's locks through the scan, so on large tables apply it in a later run.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE market.pool_cards VALIDATE CONSTRAINT pool_cards_pool_id_fkey;
ALTER TABLE market.pool_risks VALIDATE CONSTRAINT pool_risks_pool_id_fkey;
ALTER TABLE market.pool_windows VALIDATE CONSTRAINT pool_windows_pool_id_fkey;`,
  );
}

// Validation is not undone: the keys stay as 0029 left them.
async function down(): Promise<void> {}

export default { up, down } satisfies Migration;
