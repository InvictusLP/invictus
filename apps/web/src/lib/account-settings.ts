import type { Settings } from '@invictus/contracts';
import { CURRENCIES, DEADLINE_SECONDS, type Preferences } from './preference-values';

// The settings the API keeps for an account, and the browser's preferences they fill. A setting the contract does not
// hold (panel sizes, zap shortcuts, sounds, the RPC choice) stays in the browser; one it holds is read from the API.

const PRIORITY_OF: Record<Settings['priority'], Preferences['priority']> = {
  standard: 'standard',
  fast: 'priority',
  turbo: 'turbo',
};
const SPEED_OF: Record<Preferences['priority'], Settings['priority']> = {
  standard: 'standard',
  priority: 'fast',
  turbo: 'turbo',
};

/** The preferences an answer of the API sets. A value the browser has no choice for is left out, never rounded. */
export function preferencesOf(settings: Settings): Partial<Preferences> {
  const out: Partial<Preferences> = {
    slippagePercent: settings.slippagePercent,
    swapSlippagePercent: settings.swapSlippagePercent,
    maxSwapLossPercent: settings.maxSwapLossPercent,
    priceImpactPercent: settings.priceImpactPercent,
    abortOnTickDrift: settings.abortOnTickDrift,
    priority: PRIORITY_OF[settings.priority],
    maxGasUsd: settings.maxGasUsd ?? 'off',
    autoWrapNative: settings.autoWrapNative,
    zapAutoBalance: settings.zapAutoBalance,
    exitAsset: settings.exitAsset,
    confirmTransactions: settings.confirmTransactions,
    alertOutOfRange: settings.alerts.outOfRange,
    alertNearEdge: settings.alerts.nearEdge,
    alertFeesReady: settings.alerts.feesReady,
    alertTransactions: settings.alerts.transactions,
  };
  const deadline = String(settings.deadlineSeconds);
  const deadlineChoice = DEADLINE_SECONDS.find((choice) => choice === deadline);
  if (deadlineChoice) out.deadlineSeconds = deadlineChoice;
  const currency = CURRENCIES.find((choice) => choice.toUpperCase() === settings.displayCurrency);
  if (currency) out.currency = currency;
  return out;
}

/**
 * The changes of an account's settings that a change of preferences means, or null when it touches none of them.
 * The alerts are one setting: a change of one of its switches sends all four, from `after`, the preferences it makes.
 */
export function changesOf(change: Partial<Preferences>, after: Preferences) {
  const out: Partial<Record<keyof Settings, unknown>> = {};
  if (change.slippagePercent !== undefined) out.slippagePercent = change.slippagePercent;
  if (change.swapSlippagePercent !== undefined) out.swapSlippagePercent = change.swapSlippagePercent;
  if (change.maxSwapLossPercent !== undefined) out.maxSwapLossPercent = change.maxSwapLossPercent;
  if (change.priceImpactPercent !== undefined) out.priceImpactPercent = change.priceImpactPercent;
  if (change.deadlineSeconds !== undefined) out.deadlineSeconds = Number(change.deadlineSeconds);
  if (change.abortOnTickDrift !== undefined) out.abortOnTickDrift = change.abortOnTickDrift;
  if (change.priority !== undefined) out.priority = SPEED_OF[change.priority];
  if (change.maxGasUsd !== undefined) out.maxGasUsd = change.maxGasUsd === 'off' ? null : change.maxGasUsd;
  if (change.autoWrapNative !== undefined) out.autoWrapNative = change.autoWrapNative;
  if (change.zapAutoBalance !== undefined) out.zapAutoBalance = change.zapAutoBalance;
  if (change.exitAsset !== undefined) out.exitAsset = change.exitAsset;
  if (change.confirmTransactions !== undefined) out.confirmTransactions = change.confirmTransactions;
  if (change.currency !== undefined) out.displayCurrency = change.currency.toUpperCase();
  if (
    change.alertOutOfRange !== undefined ||
    change.alertNearEdge !== undefined ||
    change.alertFeesReady !== undefined ||
    change.alertTransactions !== undefined
  )
    out.alerts = {
      outOfRange: after.alertOutOfRange,
      nearEdge: after.alertNearEdge,
      feesReady: after.alertFeesReady,
      transactions: after.alertTransactions,
    };
  return Object.keys(out).length > 0 ? out : null;
}
