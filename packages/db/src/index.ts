import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { migrations } from './migrations/index.ts';

/** Migrations that build an index CONCURRENTLY and so run outside a transaction. */
const OUTSIDE_TRANSACTION: ReadonlySet<string> = new Set([
  '0035_live_consents',
  '0040_operations_recover_index',
  '0046_pool_cards_tvl_order',
  '0050_tokens_without_decimals',
  '0053_operations_waiting_index',
  '0054_console_read_indexes',
  '0056_deliveries_failed_index',
  '0058_principals_created_index',
  '0060_shares_newest_index',
]);

/** A migrator over the static list of migrations, so nothing is read from disk at run time. */
export const createMigrator = (db: Kysely<unknown>): Migrator =>
  new Migrator({
    db,
    // Merged branches shipped different 0034 migrations. Keep their recorded names and apply only missing ones.
    allowUnorderedMigrations: true,
    // PostgreSQL requires concurrent index DDL outside a transaction. Other migrations keep their own transaction.
    disableTransactions: true,
    provider: {
      getMigrations: async () =>
        Object.fromEntries(
          Object.entries(migrations).map(([name, migration]) => [
            name,
            OUTSIDE_TRANSACTION.has(name)
              ? migration
              : {
                  up: (connection: Kysely<unknown>) =>
                    connection.transaction().execute((transaction) => migration.up(transaction)),
                  down: (connection: Kysely<unknown>) =>
                    connection.transaction().execute(async (transaction) => {
                      await migration.down?.(transaction);
                    }),
                },
          ]),
        ),
    },
  });
export { type ChainBatch, chainTx, type DepthBatch, type Folded } from './chain-tx.ts';
export {
  type EnrichTarget,
  readTokenByAddress,
  type TokenEnrichment,
  writeTokenEnrichment,
} from './queries/asset/enrichment.ts';
export { type FiatRateRow, upsertFiatRates } from './queries/asset/fiat-rates.ts';
export { upsertPrices } from './queries/asset/prices.ts';
export { type RiskRow, type RiskTarget, readRiskTargets, upsertRisks } from './queries/asset/risks.ts';
export {
  readTokensWithoutDecimals,
  type TokenFacts,
  type TokenWithoutDecimals,
  writeTokenFacts,
} from './queries/asset/token-facts.ts';
export { replaceSanctioned, type SanctionedRow } from './queries/compliance/sanctions.ts';
export {
  AccessError,
  type AccessRule,
  addAccessRule,
  createInvitation,
  type InvitationRow,
  listAccessRules,
  listInvitations,
  revokeAccessRule,
  revokeInvitation,
} from './queries/console/access.ts';
export {
  AnnouncementError,
  type AnnouncementRow,
  createAnnouncement,
  listAnnouncements,
  type Slide,
  setAnnouncementPublished,
} from './queries/console/announcements.ts';
export {
  type AuditFilter,
  type AuditRow,
  readAudit,
  recordAuditExport,
  verifyAuditChain,
} from './queries/console/audit.ts';
export {
  BannerError,
  type BannerLevel,
  type BannerRow,
  createBanner,
  endBanner,
  listBanners,
} from './queries/console/banners.ts';
export { countTelegramLinks, type DeliveryBacklog, readDeliveryBacklog } from './queries/console/deliveries.ts';
export {
  ExplorerError,
  type ExplorerRow,
  listExplorers,
  setExplorer,
} from './queries/console/explorers.ts';
export { type DeploymentFlag, listFlags, setFlag, stopAllFlags } from './queries/console/flags.ts';
export { type ChainHealth, type RpcHealth, readChainHealth, readRpcHealth } from './queries/console/health.ts';
export { HookError, type HookReview, type HookRow, listHooks, reviewHook } from './queries/console/hooks.ts';
export {
  type CheckRow,
  checkMismatches,
  latestChecks,
  type MismatchRow,
} from './queries/console/integrity.ts';
export {
  acceptInvitations,
  changeRole,
  invitationHolds,
  inviteMaintainer,
  listMaintainers,
  MaintainerError,
  type MaintainerRow,
  removeMaintainer,
} from './queries/console/maintainers.ts';
export { listStuckOperations, type StuckOperation } from './queries/console/operations.ts';
export { type OverviewCounts, readOverviewCounts } from './queries/console/overview.ts';
export {
  addPasskey,
  advanceSignCount,
  findPasskey,
  listPasskeyIds,
  openConsoleSession,
  type PasskeyOwner,
  readMaintainer,
  recordMaintainerAudit,
} from './queries/console/passkeys.ts';
export {
  type OutboxBacklog,
  readOutboxBacklog,
  readWebhookBacklog,
  type WebhookBacklog,
} from './queries/console/queues.ts';
export {
  lookupSanction,
  type SanctionHit,
  sanctionsSummary,
} from './queries/console/sanctions.ts';
export { listScreeningHits, type ScreeningHit } from './queries/console/screenings.ts';
export {
  type ConsoleMaintainer,
  type ConsoleRole,
  endSession,
  requireRole,
  seedFirstMaintainer,
  touchSession,
} from './queries/console/sessions.ts';
export {
  changeSetting,
  listSettings,
  type SettingChange,
  SettingError,
  type SettingRow,
  settingAt,
  settingHistory,
} from './queries/console/settings.ts';
export { readSignups, type Signups } from './queries/console/signups.ts';
export {
  decideSuspension,
  listSuspensions,
  SuspensionError,
  type SuspensionRow,
} from './queries/console/suspensions.ts';
export {
  addTokenEntry,
  listTokenEntries,
  removeTokenEntry,
  TOKEN_LISTS,
  type TokenListEntry,
  TokenListError,
  type TokenListName,
} from './queries/console/token-lists.ts';
export {
  listTraders,
  setTraderStatus,
  TraderError,
  type TraderRow,
  type TraderStatus,
} from './queries/console/traders.ts';
export { type FeeKind, type FeeOverride, readFeeOverride } from './queries/execution/fee-override.ts';
export { lockPoolCandles, upsertCandles } from './queries/market/candles.ts';
export { type CoverageSpan, recordCoverage } from './queries/market/coverage.ts';
export { type DiscoverFigures, readDiscoverFigures } from './queries/market/discover-figures.ts';
export { writeHistory } from './queries/market/history.ts';
export {
  clearInvalidations,
  type Invalidation,
  readInvalidations,
  recordInvalidations,
} from './queries/market/invalidations.ts';
export {
  type DepthChangeRow,
  deleteDepthChangesAbove,
  insertDepthChanges,
  type PoolDepthRewind,
  type PoolDepthRow,
  pruneDepthChanges,
  readPoolDepths,
  rewindPoolDepths,
  upsertPoolDepths,
} from './queries/market/pool-depth.ts';
export { type PoolFee, type PoolFeeTarget, readPoolFeeTargets, writePoolFees } from './queries/market/pool-fees.ts';
export { readUncoveredPools, type UncoveredPool } from './queries/market/pool-history-targets.ts';
export {
  type PoolRiskRow,
  type PoolRiskTarget,
  readPoolRiskTargets,
  upsertPoolRisks,
} from './queries/market/pool-risks.ts';
export { upsertPoolStates } from './queries/market/pool-state.ts';
export { type PoolTarget, readPoolTargets } from './queries/market/pool-targets.ts';
export {
  type Announce,
  deletePoolsAbove,
  type NewPool,
  registerPools,
  type TokenStandard,
} from './queries/market/pools.ts';
export { type ProviderCandleRow, writeProviderCandles } from './queries/market/provider-candles.ts';
export {
  addLiquidityAfterSwap,
  type CandleKey,
  deleteCandles,
  deleteSwapsAbove,
  deleteSwapsByEvent,
  latestSwaps,
  type PoolRewind,
  rewindPoolStates,
  takeLiquidityBack,
} from './queries/market/rollback.ts';
export { insertSwaps, type SwapRow } from './queries/market/swaps.ts';
export { readWarmPools, type WarmPool } from './queries/market/warm-pools.ts';
export { readEnabledChains } from './queries/network/chains.ts';
export {
  CasError,
  type CheckpointKey,
  getCheckpoint,
  moveCheckpoint,
  startCheckpoint,
} from './queries/network/checkpoints.ts';
export { acquireLease, type LeaseKey, releaseLease, renewLease } from './queries/network/lease.ts';
export { quarantineEvents } from './queries/network/quarantine.ts';
export { type BackfillHolding, type BackfillMove, writeBackfill } from './queries/portfolio/backfill.ts';
export { insertCheck, type Mismatch } from './queries/system/checks.ts';
export { insertOutbox } from './queries/system/outbox.ts';
export { claimOutbox, listDispatched, markDispatched, type OutboxRow } from './queries/system/outbox-dispatch.ts';
export { markProcessed } from './queries/system/processed.ts';
export type { DB } from './schema.ts';
