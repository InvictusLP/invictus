import { describe, expect, it } from 'vitest';
import { activitySettingsSchema, defaultActivitySettings } from './settings.ts';

describe('activity settings', () => {
  it('accepts the defaults and refuses an unknown field, a bad fraction and thresholds out of order', () => {
    expect(activitySettingsSchema.parse(defaultActivitySettings)).toEqual(defaultActivitySettings);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, extra: 1 }).success).toBe(false);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, priceMove: '0,5' }).success).toBe(false);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, activePerMin: 11 }).success).toBe(false);
    for (const tauFastS of [900, 901])
      expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, tauFastS }).success).toBe(false);
    for (const bad of ['0', '0.000', `0.${'0'.repeat(70)}1`])
      for (const field of ['priceMove', 'liquidityMove'])
        expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, [field]: bad }).success).toBe(false);
  });
});
