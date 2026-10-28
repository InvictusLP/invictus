import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Stored settings whose values are decided (ADR-0189; e2e review S-2) and the names kept for INVICTUS as a username or
// a referral code. Settings with no decided value yet (pools.new_tag_days, supply.burn_addresses,
// supply.refresh_tiers, consents.required) are left out rather than guessed: a process that needs one fails closed.
const SETTINGS: Record<string, unknown> = {
  'positions.near_edge_pct': { value: 10 },
  'handles.cooldown_days': { value: 30 },
  'quotes.signing_window_s': { value: 20 },
  'quotes.refresh_s': { idle: 15, after_swap: 2 },
  'quotes.slippage_by_category': {
    pegged: '0.1',
    high: '0.5',
    mid: '0.5',
    low: '1',
    micro: '1',
    fresh: '3',
  },
};

const RESERVED = [
  'admin',
  'administrator',
  'api',
  'help',
  'invictus',
  'me',
  'mod',
  'moderator',
  'null',
  'official',
  'rewards',
  'root',
  'settings',
  'staff',
  'support',
  'system',
  'content',
  'team',
  'undefined',
  'www',
];

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

async function up(db: Kysely<unknown>): Promise<void> {
  const settings = Object.entries(SETTINGS)
    .map(([key, value]) => `(${literal(key)}, ${literal(JSON.stringify(value))})`)
    .join(',\n  ');
  const reserved = RESERVED.map((name) => `(${literal(name)}, 'both')`).join(', ');
  await asMigrator(
    db,
    `
INSERT INTO system.settings (key, value) VALUES
  ${settings};
INSERT INTO users.reserved_handles (name, kind) VALUES ${reserved};
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DELETE FROM users.reserved_handles WHERE added_by IS NULL AND name IN (${RESERVED.map(literal).join(', ')});
DELETE FROM system.settings WHERE updated_by IS NULL AND key IN (${Object.keys(SETTINGS).map(literal).join(', ')});
`,
  );
}

export default { up, down } satisfies Migration;
