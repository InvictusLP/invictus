import { type Kysely, sql } from 'kysely';

/**
 * Runs a migration's SQL as `migrator`, which owns every object (ADR-0037), then returns to the session's role so
 * Kysely's own bookkeeping is written by the connecting user. Kysely runs migrations in a transaction on Postgres, so
 * `SET LOCAL` ends with it even when the SQL fails.
 */
export const asMigrator = async (db: Kysely<unknown>, statements: string): Promise<void> => {
  await sql.raw(`SET LOCAL ROLE migrator;\nSET LOCAL lock_timeout = '10s';\n${statements}\nRESET ROLE;`).execute(db);
};
