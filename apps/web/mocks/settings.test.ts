import { describe, expect, it } from 'vitest';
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
