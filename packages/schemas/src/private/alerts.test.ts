import { describe, expect, it } from 'vitest';
import { alertRuleQuerySchema } from './alerts.ts';

describe('alert rule subject filters', () => {
  it('accepts a 200-character ID with every supported prefix', () => {
    for (const type of ['pool', 'position', 'token', 'trader', 'account']) {
      const subject = `${type}:${'x'.repeat(200)}`;
      expect(alertRuleQuerySchema.parse({ subject }).subject).toBe(subject);
    }
    expect(alertRuleQuerySchema.safeParse({ subject: `position:${'x'.repeat(201)}` }).success).toBe(false);
  });

  it('keeps the existing subject formats and optional filter', () => {
    expect(alertRuleQuerySchema.safeParse({}).success).toBe(true);
    expect(alertRuleQuerySchema.safeParse({ subject: 'pool:chain:address' }).success).toBe(true);
    for (const subject of ['', 'position:', 'position', 'wallet:id', 'operation:id', 'other:id'])
      expect(alertRuleQuerySchema.safeParse({ subject }).success).toBe(false);
  });
});
