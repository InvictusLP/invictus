import { settingsPatchSchema, settingsSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { changesOf, preferencesOf } from './account-settings';
import { DEFAULT_PREFERENCES } from './preference-values';

const settings = settingsSchema.parse({
  slippagePercent: '1',
  swapSlippagePercent: 'auto',
  maxSwapLossPercent: '0.5',
  priceImpactPercent: '3',
  deadlineSeconds: 120,
  abortOnTickDrift: false,
  priority: 'fast',
  maxGasUsd: null,
  gasReserve: null,
  autoWrapNative: true,
  zapAutoBalance: false,
  exitAsset: 'stable',
  confirmTransactions: true,
  displayCurrency: 'EUR',
  explorers: {},
  alerts: { outOfRange: true, nearEdge: false, feesReady: true, transactions: false },
  pairInversions: {},
});

describe('account settings as preferences', () => {
  it('reads each setting the browser has a choice for', () => {
    expect(preferencesOf(settings)).toMatchObject({
      slippagePercent: '1',
      deadlineSeconds: '120',
      priority: 'priority',
      maxGasUsd: 'off',
      currency: 'eur',
      alertNearEdge: false,
      exitAsset: 'stable',
    });
  });

  it('leaves out a value the browser has no choice for', () => {
    const odd = { ...settings, deadlineSeconds: 30 as const, displayCurrency: 'JPY' };
    expect(preferencesOf(odd)).not.toHaveProperty('currency');
  });

  it('turns a change of preferences into a change the contract accepts', () => {
    const change = { priority: 'priority', maxGasUsd: 'off', deadlineSeconds: '60', currency: 'idr' } as const;
    const changes = changesOf(change, { ...DEFAULT_PREFERENCES, ...change });
    expect(changes).toEqual({ priority: 'fast', maxGasUsd: 'off', deadlineSeconds: 60, displayCurrency: 'IDR' });
    expect(settingsPatchSchema.safeParse(changes).success).toBe(true);
  });

  it('sends all four alert switches when one changes', () => {
    const after = { ...DEFAULT_PREFERENCES, alertNearEdge: false };
    expect(changesOf({ alertNearEdge: false }, after)).toEqual({
      alerts: {
        outOfRange: after.alertOutOfRange,
        nearEdge: false,
        feesReady: after.alertFeesReady,
        transactions: after.alertTransactions,
      },
    });
  });

  it('answers null for a preference the API does not keep', () => {
    expect(changesOf({ theme: 'cobalt', zapUsd: 5 }, DEFAULT_PREFERENCES)).toBeNull();
  });
});
