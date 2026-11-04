import { describe, expect, it } from 'vitest';
import { defaultFollowSettings, followSettingsSchema } from './settings.ts';

describe('follow settings', () => {
  it('accepts the defaults and refuses an unknown or out-of-range field', () => {
    expect(followSettingsSchema.parse(defaultFollowSettings)).toEqual(defaultFollowSettings);
    expect(followSettingsSchema.safeParse({ ...defaultFollowSettings, margin: 65 }).success).toBe(false);
    expect(followSettingsSchema.safeParse({ ...defaultFollowSettings, extra: 1 }).success).toBe(false);
  });
});
