import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A sign-in or a key export notifies a rule once: the worker names the session or the step-up in the notification's
// payload and a repeat of its pass finds the pair taken.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `CREATE UNIQUE INDEX notifications_account_once ON alert.notifications (rule_id, (payload ->> 'session'))
       WHERE kind = 'new-login';
     CREATE UNIQUE INDEX notifications_export_once ON alert.notifications (rule_id, (payload ->> 'stepUp'))
       WHERE kind = 'key-export';`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP INDEX alert.notifications_account_once, alert.notifications_export_once;');
}

export default { up, down } satisfies Migration;
