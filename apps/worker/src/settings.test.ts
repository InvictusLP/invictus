import { describe, expect, it } from 'vitest';
import { loadWorkerSettings, settingDefaults, settingSchemas } from './settings.ts';

describe('worker settings', () => {
  it.each(Object.keys(settingSchemas) as (keyof typeof settingSchemas)[])(
    '%s: the default passes its schema',
    (key) => {
      expect(settingSchemas[key].safeParse(settingDefaults[key]).success).toBe(true);
    },
  );

  it.each([
    { ttl_ms: 15_000, renew_ms: 10_000, drain_ms: 10_000 },
    { ttl_ms: 10_000, renew_ms: 5_000, drain_ms: 10_000 },
    { ttl_ms: 15_000, renew_ms: 5_000, drain_ms: 4_000 },
  ])('worker.lease refuses %j: a holder must stop before its lease can lapse', (lease) => {
    expect(settingSchemas['worker.lease'].safeParse(lease).success).toBe(false);
  });

  it('worker.candle_repair keeps at least two days of swaps: a repair never reaches the current day', () => {
    expect(
      settingSchemas['worker.candle_repair'].safeParse({
        swap_days: 1,
        lower_days: 1,
        indexer_lag_blocks: 0,
        settle_s: 0,
        recheck_s: 1,
        max_wait_s: 0,
      }).success,
    ).toBe(false);
    expect(
      settingSchemas['worker.candle_repair'].safeParse({
        swap_days: 2,
        lower_days: 1,
        indexer_lag_blocks: 0,
        settle_s: 0,
        recheck_s: 1,
        max_wait_s: 0,
      }).success,
    ).toBe(true);
  });

  it('worker.candle_repair keeps the lower resolutions within what the database retains', () => {
    expect(
      settingSchemas['worker.candle_repair'].safeParse({
        swap_days: 2,
        lower_days: 8,
        indexer_lag_blocks: 0,
        settle_s: 0,
        recheck_s: 1,
        max_wait_s: 0,
      }).success,
    ).toBe(false);
  });

  it('uses the default for a missing or invalid row and reports its key', async () => {
    const reported: string[] = [];
    const settings = await loadWorkerSettings({
      read: async () => [{ key: 'worker.lease', value: { ttl_ms: 1, renew_ms: 1, drain_ms: 1 } }],
      onInvalid: (key) => reported.push(key),
      onError: () => undefined,
      refreshMs: 3_600_000,
    });
    settings.stop();
    expect(settings.current()['worker.lease']).toEqual(settingDefaults['worker.lease']);
    expect(reported).toContain('worker.lease');
    expect(reported).toContain('worker.queue_retention');
  });
});
