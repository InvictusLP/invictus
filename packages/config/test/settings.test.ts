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
  it('reads valid rows and defaults a missing key, reporting it', async () => {
    const { settings, onInvalid } = setup(async () => [{ key: 'activity.tau', value: 120 }]);
    const loaded = await settings;
    expect(loaded.current()).toEqual({ 'activity.tau': 120, 'bounds.pools': { max: 10 } });
    expect(onInvalid).toHaveBeenCalledExactlyOnceWith('bounds.pools');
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

  it('treats a row failing an asynchronous schema as invalid instead of rejecting', async () => {
    const onInvalid = vi.fn();
    const loaded = await loadSettings({
      schemas: { 'a.b': z.number().refine(async (n) => n > 0) },
      defaults: { 'a.b': 1 },
      read: async () => [{ key: 'a.b', value: -1 }],
      onInvalid,
      onError: vi.fn(),
      refreshMs: 1_000,
    });
    expect(loaded.current()['a.b']).toBe(1);
    expect(onInvalid).toHaveBeenCalledExactlyOnceWith('a.b');
    loaded.stop();
  });

  it('never runs two reads at once, so a slow read cannot be overtaken', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const onError = vi.fn();
      let release: () => void = () => {};
      const loaded = await loadSettings({
        schemas,
        defaults,
        read: async () => {
          calls += 1;
          if (calls === 1) return [];
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return [{ key: 'activity.tau', value: 5 }];
        },
        onInvalid: vi.fn(),
        onError,
        refreshMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toBe(2);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(loaded.current()['activity.tau']).toBe(5);
      expect(onError).not.toHaveBeenCalled();
      loaded.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('loadSettings failing read', () => {
  it('reports a read that spans several ticks and then fails once', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      let fail: () => void = () => {};
      const onError = vi.fn();
      const loaded = await loadSettings({
        schemas,
        defaults,
        read: async () => {
          calls += 1;
          if (calls === 1) return [];
          return new Promise<never>((_, reject) => {
            fail = () => reject(new Error('db down'));
          });
        },
        onInvalid: vi.fn(),
        onError,
        refreshMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      fail();
      await vi.advanceTimersByTimeAsync(0);
      expect(onError).toHaveBeenCalledOnce();
      loaded.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
