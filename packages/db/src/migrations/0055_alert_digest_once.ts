import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A daily digest is one notification per account per UTC day: the worker names the day in the notification's payload and
// a repeat of its pass finds the pair taken.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `CREATE UNIQUE INDEX notifications_digest_once ON alert.notifications (principal_id, (payload ->> 'digest'))
       WHERE payload ? 'digest';`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP INDEX alert.notifications_digest_once;');
}

export default { up, down } satisfies Migration;
