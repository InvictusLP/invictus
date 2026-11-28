import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { SCHEMAS } from './0001_foundation.ts';
import { asMigrator } from './as-migrator.ts';

const ROLES = 'api, worker, indexer, console, readonly';

// Least privilege per component, deny by default: a role reads or writes only what is granted here. The
// api cannot delete user records, write market data or read the audit log; the indexer reads no account data except
// wallet.tracked_addresses; the worker cannot write configuration; readonly sees no user rows. Erasure runs as the
// owner. Row-level security on top of these grants is the next migration.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
GRANT USAGE ON SCHEMA types TO ${ROLES};
GRANT EXECUTE ON FUNCTION types.new_public_id() TO api, worker, console;

-- Market and chain data: public, read by every role; written by the indexer and the worker.
GRANT USAGE ON SCHEMA network, dex, asset, market TO ${ROLES};
GRANT SELECT ON ALL TABLES IN SCHEMA network, dex, asset, market TO ${ROLES};
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA network, market TO indexer;   -- DELETE: reorg rollback
GRANT INSERT, UPDATE ON asset.tokens, asset.metadata, dex.hooks TO indexer;
GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA asset, market TO worker;
REVOKE INSERT, UPDATE ON asset.supply_exclusions, asset.supply_reviews, asset.anchors, asset.groups,
  asset.launchpads FROM worker;
GRANT INSERT, UPDATE ON network.day_blocks, network.rpc_health, network.heads, network.rpc_usage TO worker;
GRANT INSERT, UPDATE ON network.rpc_usage TO api;
GRANT INSERT, UPDATE ON asset.anchors, asset.groups, asset.launchpads, asset.list_entries, asset.supply_exclusions,
  network.explorers TO console;
GRANT INSERT ON asset.supply_reviews TO console;
GRANT UPDATE (review, findings, reviewed_at) ON dex.hooks TO console;

-- User data: the api under RLS; the worker through its own policies; no DELETE but the user's own lists.
GRANT USAGE ON SCHEMA users, wallet, settings, portfolio, execution, alert, reward, social, compliance, system, content
  TO api, worker;
GRANT SELECT, INSERT, UPDATE ON users.principals, users.identities, users.sessions, settings.preferences,
  users.consents, wallet.wallets, wallet.grants, users.step_ups, settings.liquidity_shapes,
  settings.pair_settings, settings.rpc_endpoints, settings.watchlist, settings.saved_views, social.shares,
  users.data_requests TO api;
GRANT DELETE ON settings.watchlist, settings.pair_settings, settings.saved_views, settings.liquidity_shapes TO api;
GRANT SELECT ON users.access_rules, users.reserved_handles TO api;
GRANT SELECT, UPDATE (used_by, used_at) ON users.invitations TO api;
GRANT SELECT ON ALL TABLES IN SCHEMA portfolio TO api;
GRANT INSERT ON portfolio.ledger TO api;                                            -- a manual correction
GRANT SELECT, INSERT, UPDATE ON execution.operations, execution.operation_subjects, execution.steps,
  execution.attempts, execution.nonces, execution.reservations, execution.fee_charges, execution.orders,
  execution.automations, execution.copy_subscriptions TO api;
GRANT SELECT ON execution.copy_actions, execution.fee_schedules, execution.fee_exemptions, execution.action_flags
  TO api;
GRANT SELECT, INSERT, UPDATE ON alert.rules TO api;
GRANT SELECT, UPDATE (read_at) ON alert.notifications TO api;
GRANT SELECT ON alert.deliveries TO api;
GRANT SELECT ON ALL TABLES IN SCHEMA reward TO api;
GRANT INSERT ON reward.claims, reward.referrals TO api;
GRANT SELECT, INSERT, UPDATE ON social.traders, social.trader_wallets TO api;
GRANT SELECT ON social.trader_stats, social.trader_days TO api;
GRANT SELECT, INSERT, DELETE ON social.follows TO api;
GRANT SELECT ON compliance.sanctioned_addresses, compliance.suspensions TO api;
GRANT INSERT ON compliance.screenings TO api;
GRANT SELECT, INSERT ON system.idempotency_keys, system.inbound_webhooks TO api;
GRANT UPDATE (processed_at) ON system.inbound_webhooks TO api;
GRANT SELECT ON system.settings, content.announcements, content.announcement_slides, content.banners
  TO api, worker, indexer;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA users, wallet, settings, portfolio, execution, alert, reward,
  social, compliance TO worker;
-- Configuration is the maintainers' alone: the worker reads it, never writes it.
REVOKE INSERT, UPDATE ON execution.fee_schedules, execution.fee_exemptions, execution.action_flags,
  reward.programs, reward.quests, reward.referral_overrides, reward.treasury_addresses, users.invitations,
  users.access_rules, users.reserved_handles FROM worker;
GRANT SELECT, INSERT, UPDATE ON system.outbox, system.queue_epoch TO worker;
GRANT SELECT, INSERT ON system.processed_events, system.checks, system.check_mismatches TO worker, indexer;
GRANT INSERT ON system.outbox TO api, indexer, console;

GRANT USAGE ON SCHEMA wallet, system, content TO indexer;
GRANT SELECT ON wallet.tracked_addresses TO indexer;  -- the only user data the indexer reads

-- Maintainers: their own schema, configuration, and the records they act on.
GRANT USAGE ON SCHEMA console, users, execution, reward, social, compliance, system, content TO console;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA console TO console;
GRANT SELECT, INSERT, UPDATE ON users.invitations, users.access_rules, users.reserved_handles,
  execution.fee_schedules, execution.fee_exemptions, execution.action_flags, reward.programs, reward.quests,
  reward.referral_overrides, reward.treasury_addresses, system.settings, content.announcements,
  content.announcement_slides, content.banners TO console;
GRANT SELECT, INSERT ON system.settings_history TO console;
GRANT SELECT, UPDATE (status, tx_hash, paid_by, paid_at) ON reward.claims TO console;
GRANT SELECT, UPDATE (decision, decided_by, decided_at) ON compliance.suspensions TO console;
GRANT SELECT, UPDATE (status, status_reason) ON social.traders TO console;

-- The audit log is written, never read, by the components.
GRANT USAGE ON SCHEMA audit TO api, worker, console;
GRANT INSERT ON audit.log, audit.ips TO api, worker, console;
-- The maintainers' viewer of the log; the addresses (audit.ips) stay unread.
GRANT SELECT ON audit.log TO console;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  const schemas = ['types', ...SCHEMAS].join(', ');
  await asMigrator(
    db,
    `
REVOKE ALL ON ALL TABLES IN SCHEMA ${schemas} FROM ${ROLES};
REVOKE EXECUTE ON FUNCTION types.new_public_id() FROM api, worker, console;
REVOKE ALL ON SCHEMA ${schemas} FROM ${ROLES};
`,
  );
}

export default { up, down } satisfies Migration;
