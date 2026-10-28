// Applies or rolls back migrations: `pnpm --filter @invictus/db migrate [latest|up|down|reset]`, with DATABASE_URL.
import { Kysely, PostgresDialect } from 'kysely';
import { type MigrationResultSet, NO_MIGRATIONS } from 'kysely/migration';
import pg from 'pg';
import { createMigrator } from './index.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(2);
}
const command = process.argv[2] ?? 'latest';
const db = new Kysely<unknown>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }),
});
const migrator = createMigrator(db);
const run: Record<string, () => Promise<MigrationResultSet>> = {
  latest: () => migrator.migrateToLatest(),
  up: () => migrator.migrateUp(),
  down: () => migrator.migrateDown(),
  reset: () => migrator.migrateTo(NO_MIGRATIONS),
};
const step = run[command];
if (!step) {
  console.error(`Unknown command ${command}: use ${Object.keys(run).join(', ')}`);
  process.exit(2);
}
const { error, results } = await step();
for (const r of results ?? []) console.log(`${r.status} ${r.direction.toLowerCase()} ${r.migrationName}`);
await db.destroy();
if (error) {
  console.error(error);
  process.exit(1);
}
