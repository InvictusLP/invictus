import { type Kysely, sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Called with the root database by createMigrator: CONCURRENTLY cannot run in a transaction.
async function run(db: Kysely<unknown>, statement: string): Promise<void> {
  await db.connection().execute(async (connection) => {
    await sql.raw('SET ROLE migrator').execute(connection);
    try {
      await sql.raw(statement).execute(connection);
    } finally {
      await sql.raw('RESET ROLE').execute(connection);
    }
  });
}

async function up(db: Kysely<unknown>): Promise<void> {
  // A failed concurrent build leaves an invalid index. Retry without discarding any consent history.
  const existing = await sql<{ indisvalid: boolean }>`
    SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('users.consents_live_text_key')
  `.execute(db);
  if (existing.rows[0]?.indisvalid === false) {
    await run(db, 'DROP INDEX CONCURRENTLY users.consents_live_text_key');
  }
  await run(
    db,
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS consents_live_text_key
     ON users.consents (principal_id, kind, text_version) WHERE withdrawn_at IS NULL`,
  );
  await run(
    db,
    `COMMENT ON INDEX users.consents_live_text_key IS
     'Live consent lookup and idempotent acceptance of a text by its principal'`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, 'DROP INDEX CONCURRENTLY IF EXISTS users.consents_live_text_key');
}

export default { up, down } satisfies Migration;
