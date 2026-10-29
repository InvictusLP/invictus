import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Defaults of the indexer's and worker's tunables (ADR-0206): activity, field-group bounds, attention, anti-entropy,
// the due queue and provider budgets. Values are freshness.md §4–§7 and providers.md §5; `toMeasure: true` marks a
// design value the replay of freshness.md §10 is to confirm, so a later change is a settings edit, not a migration.
// Not seeded: the anchor peg deviation (ADR-0207, Proposed) has no value in the research; a process that needs it fails
// closed, as 0015 does for its own gaps.
const SETTINGS: Record<string, unknown> = {
  'activity.rate_tau_s': { fast: 60, slow: 900 },
  'activity.class_thresholds_per_min': { busy: 10, active: 1 },
  'activity.impact_price_move_pct': { value: '0.5' },
  'activity.impact_liquidity_change_pct': { value: 10, toMeasure: true },
  'activity.impact_busy_s': { value: 120 },
  // How long a pool's balances and TVL may wait after its event before they are read; idle pools only by anti-entropy.
  'freshness.delta_bounds_s': { balances: { busy: 15, active: 15, slow: 120 } },
  'freshness.hot_delta_bound_s': { value: 15 },
  // How old a figure no event carries may be, by the pool's attention level.
  'attention.refresh_bounds_s': {
    market_cap: { hot: 60, warm: 900, cooling: 21600, cold: 86400 },
    security: { hot: 86400, warm: 86400, cooling: 604800 },
    fee_growth: { warm: 60, cooling: 86400 },
  },
  'attention.hot_heartbeat_s': { every: 20, hold: 60 },
  'attention.cooling_hold_s': { value: 86400 },
  'attention.search_hold_s': { value: 900, toMeasure: true },
  'attention.trending_rate_ratio': { value: 5 },
  'attention.full_read_s': { value: 30 },
  'attention.trim_s': { value: 60 },
  'anti_entropy.cadence_s': { warm: 300, cooling: 3600, toMeasure: true },
  'due.lookahead_ms': { value: 250, toMeasure: true },
  // One month of each keyed allowance and one day of the keyless one (providers.md §5.2–§5.4); past the stop share only
  // security calls go on.
  'providers.budgets': {
    codex: { month_cu: 10000, reserve_cu: 1000 },
    mobula: { month_credits: 10000, reserve_credits: 1600 },
    geckoterminal: { day_requests: 6000 },
  },
  'providers.budget_stop_pct': { value: 90 },
};

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

async function up(db: Kysely<unknown>): Promise<void> {
  const rows = Object.entries(SETTINGS)
    .map(([key, value]) => `(${literal(key)}, ${literal(JSON.stringify(value))})`)
    .join(',\n  ');
  await asMigrator(db, `INSERT INTO system.settings (key, value) VALUES\n  ${rows}\nON CONFLICT (key) DO NOTHING;`);
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `DELETE FROM system.settings WHERE updated_by IS NULL AND key IN (${Object.keys(SETTINGS).map(literal).join(', ')});`,
  );
}

export default { up, down } satisfies Migration;
