import { describe, expect, it } from 'vitest';
import { activitySettingsSchema, defaultActivitySettings } from './settings.ts';

describe('activity settings', () => {
  it('accepts the defaults and refuses an unknown field, a bad fraction and thresholds out of order', () => {
    expect(activitySettingsSchema.parse(defaultActivitySettings)).toEqual(defaultActivitySettings);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, extra: 1 }).success).toBe(false);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, priceMove: '0,5' }).success).toBe(false);
    expect(activitySettingsSchema.safeParse({ ...defaultActivitySettings, activePerMin: 11 }).success).toBe(false);
  });
});
