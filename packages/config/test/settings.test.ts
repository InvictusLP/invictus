import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadSettings, type SettingsRow } from '../src/index.ts';

const schemas = { 'activity.tau': z.number().positive(), 'bounds.pools': z.object({ max: z.number().int() }) };
const defaults = { 'activity.tau': 60, 'bounds.pools': { max: 10 } };

const setup = (rows: () => Promise<SettingsRow[]>) => {
  const onInvalid = vi.fn();
  const onError = vi.fn();
  const settings = loadSettings({ schemas, defaults, read: rows, onInvalid, onError, refreshMs: 1_000 });
  return { settings, onInvalid, onError };
};

describe('loadSettings', () => {
  it('reads valid rows and defaults missing keys without reporting them', async () => {
    const { settings, onInvalid } = setup(async () => [{ key: 'activity.tau', value: 120 }]);
    const loaded = await settings;
    expect(loaded.current()).toEqual({ 'activity.tau': 120, 'bounds.pools': { max: 10 } });
    expect(onInvalid).not.toHaveBeenCalled();
    loaded.stop();
  });

  it('falls back to the default of an invalid row and reports its key', async () => {
    const { settings, onInvalid } = setup(async () => [
      { key: 'activity.tau', value: -5 },
      { key: 'bounds.pools', value: { max: 20 } },
    ]);
    const loaded = await settings;
    expect(loaded.current()).toEqual({ 'activity.tau': 60, 'bounds.pools': { max: 20 } });
    expect(onInvalid).toHaveBeenCalledExactlyOnceWith('activity.tau');
    loaded.stop();
  });

  it('exposes a frozen object', async () => {
    const loaded = await setup(async () => []).settings;
    expect(Object.isFrozen(loaded.current())).toBe(true);
    expect(Object.isFrozen(loaded.current()['bounds.pools'])).toBe(true);
    loaded.stop();
  });

  it('picks up a changed row on the refresh interval and keeps the last values when a read fails', async () => {
    vi.useFakeTimers();
    try {
      let value: unknown = 90;
      let failing = false;
      const { settings, onError } = setup(async () => {
        if (failing) throw new Error('db down');
        return [{ key: 'activity.tau', value }];
      });
      const loaded = await settings;
      expect(loaded.current()['activity.tau']).toBe(90);
      value = 30;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(loaded.current()['activity.tau']).toBe(30);
      failing = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onError).toHaveBeenCalledOnce();
      expect(loaded.current()['activity.tau']).toBe(30);
      loaded.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
