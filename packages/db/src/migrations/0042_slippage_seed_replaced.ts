import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The auto slippage by token category is the api's setting `api.quote`, with its own default and bounds. The seeded
// row under another name carried other figures and nothing reads it, so two values for one setting would only mislead.
const OLD = {
  pegged: '0.1',
  high: '0.5',
  mid: '0.5',
  low: '1',
  micro: '1',
  fresh: '3',
};

async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, `DELETE FROM system.settings WHERE key = 'quotes.slippage_by_category';`);
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `INSERT INTO system.settings (key, value) VALUES ('quotes.slippage_by_category', '${JSON.stringify(OLD)}')
     ON CONFLICT (key) DO NOTHING;`,
  );
}

export default { up, down } satisfies Migration;
