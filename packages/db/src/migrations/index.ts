import type { Migration } from 'kysely/migration';
import foundation from './0001_foundation.ts';
import consoleSchema from './0002_console.ts';
import networkDex from './0003_network_dex.ts';
import asset from './0004_asset.ts';
import marketPools from './0005_market_pools.ts';
import marketPositions from './0006_market_positions.ts';
import marketSeries from './0007_market_series.ts';
import users from './0008_users.ts';
import portfolio from './0009_portfolio.ts';
import social from './0010_social.ts';
import execution from './0011_execution.ts';
import executionOrders from './0012_execution_orders.ts';
import alertReward from './0013_alert_reward.ts';
import complianceSystemAudit from './0014_compliance_system_audit.ts';
import seeds from './0015_seeds.ts';
import grants from './0016_grants.ts';
import rls from './0017_rls.ts';
import indexerLease from './0018_indexer_lease.ts';
import quarantine from './0019_quarantine.ts';
import writers from './0020_writers.ts';
import settingsSeed from './0021_settings_seed.ts';
import outboxTrace from './0022_outbox_trace.ts';
import outboxTraceValidate from './0023_outbox_trace_validate.ts';
import indexerPairs from './0024_indexer_pairs.ts';
import poolDepthWriter from './0025_pool_depth_writer.ts';
import poolDepthValidate from './0026_pool_depth_validate.ts';
import riskRetry from './0027_risk_retry.ts';
import riskRetryValidate from './0028_risk_retry_validate.ts';
import poolChildrenCascade from './0029_pool_children_cascade.ts';
import poolChildrenCascadeValidate from './0030_pool_children_cascade_validate.ts';
import candleCoverageWriters from './0031_candle_coverage_writers.ts';
import poolDaysRollback from './0031_pool_days_rollback.ts';
import idempotencyPurge from './0032_idempotency_purge.ts';
import sanctionsDelist from './0033_sanctions_delist.ts';
import handleTaken from './0034_handle_taken.ts';
import idempotencyPurgeIdentity from './0034_idempotency_purge_identity.ts';
import liveConsents from './0035_live_consents.ts';
import consentsWithdrawOnly from './0036_consents_withdraw_only.ts';
import auditAppend from './0037_audit_append.ts';
import signerRole from './0038_signer_role.ts';
import signerRoleValidate from './0039_signer_role_validate.ts';
import operationsRecoverIndex from './0040_operations_recover_index.ts';
import providerBarFigures from './0041_provider_bar_figures.ts';
import slippageSeedReplaced from './0042_slippage_seed_replaced.ts';
import poolReserves from './0043_pool_reserves.ts';
import poolRiskObservation from './0044_pool_risk_observation.ts';
import poolInvalidations from './0045_pool_invalidations.ts';
import alertRuleDeleted from './0046_alert_rule_deleted.ts';
import poolCardsTvlOrder from './0046_pool_cards_tvl_order.ts';
import feeOverrides from './0047_fee_overrides.ts';
import telegramLinkCodes from './0047_telegram_link_codes.ts';
import positionValuations from './0048_position_valuations.ts';
import alertRangeState from './0049_alert_range_state.ts';
import consoleIntegrityRead from './0049_console_integrity_read.ts';
import alertAccountOnce from './0050_alert_account_once.ts';
import consoleQueuesRead from './0050_console_queues_read.ts';
import tokensWithoutDecimals from './0050_tokens_without_decimals.ts';
import consoleScreeningsRead from './0051_console_screenings_read.ts';
import leaderboardSnapshotRead from './0051_leaderboard_snapshot_read.ts';
import poolCurve from './0051_pool_curve.ts';
import consoleOperationsRead from './0052_console_operations_read.ts';
import poolFees from './0052_pool_fees.ts';
import idempotencyResponse from './0053_idempotency_response.ts';
import operationsWaitingIndex from './0053_operations_waiting_index.ts';
import consoleGrants from './0054_console_grants.ts';
import consoleReadIndexes from './0054_console_read_indexes.ts';
import alertDigestOnce from './0055_alert_digest_once.ts';
import consoleDeliveriesRead from './0055_console_deliveries_read.ts';
import deliveriesFailedIndex from './0056_deliveries_failed_index.ts';
import consoleSignupsRead from './0057_console_signups_read.ts';
import principalsCreatedIndex from './0058_principals_created_index.ts';
import telegramQueuePage from './0061_telegram_queue_page.ts';
import telegramPrincipalOf from './0062_telegram_principal_of.ts';
import consoleTelegramLinksRead from './0063_console_telegram_links_read.ts';
import workerJobs from './0064_worker_jobs.ts';
import telegramDetails from './0065_telegram_delivery_details.ts';
import sessionLookup from './0066_session_lookup.ts';
import readonlyPublicReads from './0067_readonly_public_reads.ts';
import marketWork from './0068_market_work.ts';
import positionHistories from './0069_position_histories.ts';
import swapMinutes from './0070_swap_minutes.ts';
import poolObservation from './0071_pool_observation.ts';
import auditWork from './0072_audit_work.ts';

/** Every migration, in order. A name is never changed once it has run anywhere. */
export const migrations: Record<string, Migration> = {
  '0001_foundation': foundation,
  '0002_console': consoleSchema,
  '0003_network_dex': networkDex,
  '0004_asset': asset,
  '0005_market_pools': marketPools,
  '0006_market_positions': marketPositions,
  '0007_market_series': marketSeries,
  '0008_users': users,
  '0009_portfolio': portfolio,
  '0010_social': social,
  '0011_execution': execution,
  '0012_execution_orders': executionOrders,
  '0013_alert_reward': alertReward,
  '0014_compliance_system_audit': complianceSystemAudit,
  '0015_seeds': seeds,
  '0016_grants': grants,
  '0017_rls': rls,
  '0018_indexer_lease': indexerLease,
  '0019_quarantine': quarantine,
  '0020_writers': writers,
  '0021_settings_seed': settingsSeed,
  '0022_outbox_trace': outboxTrace,
  '0023_outbox_trace_validate': outboxTraceValidate,
  '0024_indexer_pairs': indexerPairs,
  '0025_pool_depth_writer': poolDepthWriter,
  '0026_pool_depth_validate': poolDepthValidate,
  '0027_risk_retry': riskRetry,
  '0028_risk_retry_validate': riskRetryValidate,
  '0029_pool_children_cascade': poolChildrenCascade,
  '0030_pool_children_cascade_validate': poolChildrenCascadeValidate,
  '0031_candle_coverage_writers': candleCoverageWriters,
  '0031_pool_days_rollback': poolDaysRollback,
  '0032_idempotency_purge': idempotencyPurge,
  '0033_sanctions_delist': sanctionsDelist,
  '0034_handle_taken': handleTaken,
  '0034_idempotency_purge_identity': idempotencyPurgeIdentity,
  '0035_live_consents': liveConsents,
  '0036_consents_withdraw_only': consentsWithdrawOnly,
  '0037_audit_append': auditAppend,
  '0038_signer_role': signerRole,
  '0039_signer_role_validate': signerRoleValidate,
  '0040_operations_recover_index': operationsRecoverIndex,
  '0041_provider_bar_figures': providerBarFigures,
  '0042_slippage_seed_replaced': slippageSeedReplaced,
  '0043_pool_reserves': poolReserves,
  '0044_pool_risk_observation': poolRiskObservation,
  '0045_pool_invalidations': poolInvalidations,
  '0046_alert_rule_deleted': alertRuleDeleted,
  '0046_pool_cards_tvl_order': poolCardsTvlOrder,
  '0047_fee_overrides': feeOverrides,
  '0047_telegram_link_codes': telegramLinkCodes,
  '0048_position_valuations': positionValuations,
  '0049_alert_range_state': alertRangeState,
  '0049_console_integrity_read': consoleIntegrityRead,
  '0050_alert_account_once': alertAccountOnce,
  '0050_console_queues_read': consoleQueuesRead,
  '0050_tokens_without_decimals': tokensWithoutDecimals,
  '0051_console_screenings_read': consoleScreeningsRead,
  '0051_leaderboard_snapshot_read': leaderboardSnapshotRead,
  '0051_pool_curve': poolCurve,
  '0052_console_operations_read': consoleOperationsRead,
  '0052_pool_fees': poolFees,
  '0053_idempotency_response': idempotencyResponse,
  '0053_operations_waiting_index': operationsWaitingIndex,
  '0054_console_grants': consoleGrants,
  '0054_console_read_indexes': consoleReadIndexes,
  '0055_alert_digest_once': alertDigestOnce,
  '0055_console_deliveries_read': consoleDeliveriesRead,
  '0056_deliveries_failed_index': deliveriesFailedIndex,
  '0057_console_signups_read': consoleSignupsRead,
  '0058_principals_created_index': principalsCreatedIndex,
  '0061_telegram_queue_page': telegramQueuePage,
  '0062_telegram_principal_of': telegramPrincipalOf,
  '0063_console_telegram_links_read': consoleTelegramLinksRead,
  '0064_worker_jobs': workerJobs,
  '0065_telegram_delivery_details': telegramDetails,
  '0066_session_lookup': sessionLookup,
  '0067_readonly_public_reads': readonlyPublicReads,
  '0068_market_work': marketWork,
  '0069_position_histories': positionHistories,
  '0070_swap_minutes': swapMinutes,
  '0071_pool_observation': poolObservation,
  '0072_audit_work': auditWork,
};
