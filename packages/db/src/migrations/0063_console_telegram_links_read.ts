import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The maintainers see when a failed delivery failed (acked_at is when the channel answered) and how many chats are
// linked to Telegram. The count comes from one function: the console role reads no identity, only the number.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT SELECT (acked_at) ON alert.deliveries TO console;
CREATE FUNCTION users.count_telegram_links() RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*) FROM users.identities WHERE provider = 'telegram' AND unlinked_at IS NULL
$$;
REVOKE ALL ON FUNCTION users.count_telegram_links() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION users.count_telegram_links() TO console;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP FUNCTION users.count_telegram_links();
REVOKE SELECT (acked_at) ON alert.deliveries FROM console;
`,
  );
}

export default { up, down } satisfies Migration;
