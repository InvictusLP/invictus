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

const INDEXES = [
  {
    name: 'inbound_webhooks_unapplied_idx',
    table: 'system.inbound_webhooks',
    create: 'received_at) WHERE processed_at IS NULL',
    reads: "The console's webhook backlog: received and not yet applied, oldest first",
  },
  {
    name: 'screenings_hits_idx',
    table: 'compliance.screenings',
    create: 'checked_at DESC, id DESC) WHERE matched',
    reads: "The console's screening hits, newest first by keyset",
  },
] as const;

async function up(db: Kysely<unknown>): Promise<void> {
  for (const index of INDEXES) {
    const schema = index.table.split('.')[0];
    // A failed concurrent build leaves an invalid index: drop it and build again.
    const existing = await sql<{ indisvalid: boolean }>`
      SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${`${schema}.${index.name}`})`.execute(db);
    if (existing.rows[0]?.indisvalid === false) await run(db, `DROP INDEX CONCURRENTLY ${schema}.${index.name}`);
    await run(db, `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ON ${index.table} (${index.create}`);
    await run(db, `COMMENT ON INDEX ${schema}.${index.name} IS '${index.reads.replaceAll("'", "''")}'`);
  }
}

async function down(db: Kysely<unknown>): Promise<void> {
  for (const index of INDEXES)
    await run(db, `DROP INDEX CONCURRENTLY IF EXISTS ${index.table.split('.')[0]}.${index.name}`);
}

export default { up, down } satisfies Migration;
