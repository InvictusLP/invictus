// `GET` and `PATCH /v1/me/settings`: the account's settings. They live in the mock's memory, so a change is in the next
// read, and a change made on an old revision is refused with 409 as the API refuses it.
import {
  type Settings,
  type SettingsDocument,
  settingsChangeSchema,
  settingsDocumentSchema,
  settingsSchema,
} from '@invictus/contracts';
import { compareRatios, parseRatio } from '@invictus/core';
import { error, type MockResponse, type Scenario } from './pools.ts';

const DEFAULTS: Settings = {
  slippagePercent: 'auto',
  swapSlippagePercent: 'auto',
  maxSwapLossPercent: '0.5',
  priceImpactPercent: '3',
  deadlineSeconds: 60,
  abortOnTickDrift: true,
  priority: 'standard',
  maxGasUsd: '5',
  gasReserve: null,
  autoWrapNative: true,
  zapAutoBalance: true,
  exitAsset: 'auto',
  confirmTransactions: true,
  displayCurrency: 'USD',
  explorers: {},
  alerts: { outOfRange: true, nearEdge: true, feesReady: true, transactions: true },
  pairInversions: {},
};

const BOUNDS: SettingsDocument['bounds'] = {
  slippagePercent: { min: '0.01', max: '50' },
  swapSlippagePercent: { min: '0.01', max: '50' },
  maxSwapLossPercent: { min: '0.01', max: '10' },
  priceImpactPercent: { min: '0.01', max: '50' },
  maxGasUsd: { min: '0.01', max: '1000' },
  priority: { options: ['standard', 'fast', 'turbo'] },
  exitAsset: { options: ['auto', 'native', 'stable'] },
  deadlineSeconds: { options: ['30', '60', '120', '300'] },
};

export function createSettings(scenario: Scenario) {
  let changed: Partial<Settings> = {};
  let revision = 0;
  const document = (now: number): MockResponse => {
    if (scenario === 'error-500') return error(500, 'internal', 'The settings could not be read.');
    if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
    const body: SettingsDocument = {
      settings: settingsSchema.parse({ ...DEFAULTS, ...changed }),
      defaults: DEFAULTS,
      bounds: BOUNDS,
      revision,
      asOf: now,
    };
    return { status: 200, body: settingsDocumentSchema.parse(body) };
  };
  return {
    read: document,
    change(body: unknown, now: number): MockResponse {
      const request = settingsChangeSchema.safeParse(body);
      if (!request.success) return error(400, 'bad_request', 'The change is not a valid settings change.');
      for (const [field, value] of Object.entries(request.data.changes)) {
        const bound = BOUNDS[field];
        if (
          typeof value !== 'string' ||
          value === 'auto' ||
          (field === 'maxGasUsd' && value === 'off') ||
          !bound ||
          !('min' in bound)
        )
          continue;
        const ratio = parseRatio(value);
        if (compareRatios(ratio, parseRatio(bound.min)) < 0 || compareRatios(ratio, parseRatio(bound.max)) > 0)
          return error(400, 'out_of_bounds', 'A setting is outside its range.');
      }
      if (request.data.revision !== revision) return error(409, 'stale_revision', 'The settings changed meanwhile.');
      const next: Record<string, unknown> = { ...changed };
      for (const [key, value] of Object.entries(request.data.changes)) {
        if (value === null || value === undefined) delete next[key];
        else next[key] = key === 'maxGasUsd' && value === 'off' ? null : value;
      }
      const checked = settingsSchema.safeParse({ ...DEFAULTS, ...next });
      if (!checked.success) return error(400, 'bad_request', 'A setting is out of its bounds.');
      changed = next as Partial<Settings>;
      revision += 1;
      return document(now);
    },
  };
}
