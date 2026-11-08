import { settingsDocumentSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { changesOf, preferencesOf } from '../src/lib/account-settings';
import { DEFAULT_PREFERENCES } from '../src/lib/preference-values';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const runtime = () => createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const change = (revision: number, changes: unknown) =>
  ({ method: 'PATCH', body: { revision, changes }, idempotencyKey: 'k' }) as const;

describe('mock settings', () => {
  it('keeps a change and counts the revision', () => {
    const mock = runtime();
    const done = mock.request('/v1/me/settings', change(0, { priority: 'fast' }));
    expect(done.status).toBe(200);
    expect((done.body as { revision: number }).revision).toBe(1);
    expect((mock.request('/v1/me/settings').body as { settings: { priority: string } }).settings.priority).toBe('fast');
  });

  it('keeps None through a change and a fresh read, and null resets the gas limit', () => {
    const mock = runtime();
    const changes = changesOf({ maxGasUsd: 'off' }, { ...DEFAULT_PREFERENCES, maxGasUsd: 'off' });
    const done = mock.request('/v1/me/settings', change(0, changes));
    expect(done.status).toBe(200);
    expect(settingsDocumentSchema.parse(done.body).settings.maxGasUsd).toBeNull();
    const read = settingsDocumentSchema.parse(mock.request('/v1/me/settings').body);
    expect(read.settings.maxGasUsd).toBeNull();
    expect(preferencesOf(read.settings).maxGasUsd).toBe('off');
    expect(mock.request('/v1/me/settings', change(read.revision, { maxGasUsd: null })).status).toBe(200);
    const reset = settingsDocumentSchema.parse(mock.request('/v1/me/settings').body);
    expect(reset.settings.maxGasUsd).toBe(reset.defaults.maxGasUsd);
    expect(reset.settings.maxGasUsd).toBe('5');
  });

  it.each([
    ['slippagePercent', '0.01', '50', '0.009', '50.000000000000000001'],
    ['swapSlippagePercent', '0.01', '50', '0.009', '50.000000000000000001'],
    ['maxSwapLossPercent', '0.01', '10', '0.009', '10.000000000000000001'],
    ['priceImpactPercent', '0.01', '50', '0.009', '50.000000000000000001'],
    ['maxGasUsd', '0.01', '1000', '0.009', '1000.000000000000000001'],
  ])('enforces the inclusive bounds for %s without changing state on rejection', (field, min, max, below, above) => {
    const mock = runtime();
    const initial = settingsDocumentSchema.parse(mock.request('/v1/me/settings').body);
    expect(initial.bounds[field]).toEqual({ min, max });
    for (const value of [below, above]) {
      expect(mock.request('/v1/me/settings', change(0, { [field]: value, priority: 'fast' })).status).toBe(400);
      expect(settingsDocumentSchema.parse(mock.request('/v1/me/settings').body)).toEqual(initial);
    }
    for (const [revision, value] of [min, max].entries()) {
      const done = mock.request('/v1/me/settings', change(revision, { [field]: value }));
      expect(done.status).toBe(200);
      expect(settingsDocumentSchema.parse(done.body).settings).toHaveProperty(field, value);
    }
    expect(mock.request('/v1/me/settings', change(2, { [field]: null })).status).toBe(200);
    expect(settingsDocumentSchema.parse(mock.request('/v1/me/settings').body).settings).toEqual(initial.settings);
  });

  it.each(['slippagePercent', 'swapSlippagePercent'])('accepts auto for %s', (field) => {
    const mock = runtime();
    expect(mock.request('/v1/me/settings', change(0, { [field]: 'auto' })).status).toBe(200);
  });

  it('refuses a stale revision with 409', () => {
    const mock = runtime();
    mock.request('/v1/me/settings', change(0, { priority: 'fast' }));
    expect(mock.request('/v1/me/settings', change(0, { priority: 'turbo' })).status).toBe(409);
  });

  it('resets a setting to its default with null', () => {
    const mock = runtime();
    mock.request('/v1/me/settings', change(0, { priority: 'fast' }));
    mock.request('/v1/me/settings', change(1, { priority: null }));
    expect((mock.request('/v1/me/settings').body as { settings: { priority: string } }).settings.priority).toBe(
      'standard',
    );
  });
});
