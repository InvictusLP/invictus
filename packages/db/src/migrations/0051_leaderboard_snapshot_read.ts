import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The leaderboard page says when its snapshot was taken. A snapshot row holds only its id and time, no account.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'GRANT SELECT ON reward.leaderboard_snapshots TO api;');
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'REVOKE SELECT ON reward.leaderboard_snapshots FROM api;');
}

export default { up, down } satisfies Migration;
