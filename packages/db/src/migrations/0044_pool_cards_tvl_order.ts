import { type Kysely, sql } from 'kysely';
import type { Migration } from 'kysely/migration';

const INDEX = 'pool_cards_tvl_order_idx';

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
  // A failed concurrent build leaves an invalid index; drop it so the retry builds a whole one.
  const existing = await sql<{ indisvalid: boolean }>`
    SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${`market.${INDEX}`})
  `.execute(db);
  if (existing.rows[0]?.indisvalid === false) await run(db, `DROP INDEX CONCURRENTLY market.${INDEX}`);
  await run(
    db,
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX} ON market.pool_cards (tvl_usd DESC NULLS LAST, pool_id)`,
  );
  await run(
    db,
    `COMMENT ON INDEX market.${INDEX} IS
     'Global TVL order: the empty-text pool search and the Discover list without a chain filter'`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, `DROP INDEX CONCURRENTLY IF EXISTS market.${INDEX}`);
}

export default { up, down } satisfies Migration;
