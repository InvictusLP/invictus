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
  // A failed concurrent build leaves an invalid index: drop it and build again.
  const existing = await sql<{ indisvalid: boolean }>`
    SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('execution.operations_waiting_idx')`.execute(db);
  if (existing.rows[0]?.indisvalid === false) await run(db, 'DROP INDEX CONCURRENTLY execution.operations_waiting_idx');
  await run(
    db,
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS operations_waiting_idx ON execution.operations (updated_at)
     WHERE status IN ('submitted', 'pending')`,
  );
  await run(
    db,
    `COMMENT ON INDEX execution.operations_waiting_idx IS
     'The console''s stuck-operations read: still waiting on the chain, oldest first'`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, 'DROP INDEX CONCURRENTLY IF EXISTS execution.operations_waiting_idx');
}

export default { up, down } satisfies Migration;
