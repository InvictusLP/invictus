import { type Kysely, sql } from 'kysely';
import type { Migration } from 'kysely/migration';

const INDEX = 'tokens_without_decimals_idx';

// Called with the root database by createMigrator: CONCURRENTLY cannot run in a transaction.
async function run(db: Kysely<unknown>, statement: string): Promise<void> {
  await db.connection().execute(async (connection) => {
    const previous = await sql<{ lock_timeout: string }>`SHOW lock_timeout`.execute(connection);
    const timeout = previous.rows[0]?.lock_timeout;
    if (timeout === undefined) throw new Error('Missing connection lock_timeout');
    await sql.raw('SET ROLE migrator').execute(connection);
    try {
      await sql`SET lock_timeout = '10s'`.execute(connection);
      await sql.raw(statement).execute(connection);
    } finally {
      try {
        await sql`SELECT set_config('lock_timeout', ${timeout}, false)`.execute(connection);
      } finally {
        await sql.raw('RESET ROLE').execute(connection);
      }
    }
  });
}

async function up(db: Kysely<unknown>): Promise<void> {
  // A failed concurrent build leaves an invalid index; drop it so the retry builds a whole one.
  const existing = await sql<{ indisvalid: boolean }>`
    SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${`asset.${INDEX}`})
  `.execute(db);
  if (existing.rows[0]?.indisvalid === false) await run(db, `DROP INDEX CONCURRENTLY asset.${INDEX}`);
  await run(
    db,
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX} ON asset.tokens (chain_no, token_id) WHERE standard = 'erc20' AND decimals IS NULL`,
  );
  await run(
    db,
    `COMMENT ON INDEX asset.${INDEX} IS
     'The token metadata read: the next ERC-20 tokens of a chain whose decimals are not stored yet'`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await run(db, `DROP INDEX CONCURRENTLY IF EXISTS asset.${INDEX}`);
}

export default { up, down } satisfies Migration;
