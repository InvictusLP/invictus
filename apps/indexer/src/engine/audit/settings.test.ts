import { describe, expect, it } from 'vitest';
import { auditSettingsSchema, defaultAuditSettings } from './settings.ts';

describe('audit settings', () => {
  it('accepts the defaults, which carry the stated capacity', () => {
    expect(auditSettingsSchema.parse(defaultAuditSettings)).toEqual(defaultAuditSettings);
    expect(defaultAuditSettings.queueCapacity).toBe(10_000);
  });

  it.each([
    { queueCapacity: 0 },
    { span: 0 },
    { span: 2001 },
    { receiptConcurrency: 33 },
    { headerConcurrency: 0 },
    { retryMs: 10 },
    { softKeys: 50_001 },
    { hardKeys: 99_999 },
    { maxSpans: 0 },
    { unknown: 1 },
  ])('rejects %j', (patch) => {
    expect(auditSettingsSchema.safeParse({ ...defaultAuditSettings, ...patch }).success).toBe(false);
  });
});
