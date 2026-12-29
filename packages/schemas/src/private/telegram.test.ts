import { describe, expect, it } from 'vitest';
import { problemSchema, webOnlyProblemSchema } from '../errors.ts';
import { deliveryQuerySchema, deliverySchema } from './telegram.ts';

const delivery = {
  id: 'Xq3v9Kp2LmN8RtY4',
  telegramUser: '123456789',
  kind: 'alert',
  text: 'Your position is out of range.',
  href: '/positions',
  createdAt: 1_760_000_000,
};

describe('telegram deliveries', () => {
  it('accepts a delivery and refuses an unknown field, a bad user or an off-origin link', () => {
    expect(deliverySchema.safeParse(delivery).success).toBe(true);
    const fired = {
      ...delivery,
      alertKind: 'price-move',
      notificationId: 'notice-001',
      ruleId: 'rule-001',
      digest: false,
    };
    expect(deliverySchema.parse(fired)).toEqual(fired);
    expect(deliverySchema.safeParse({ ...fired, ruleId: 'not/a/path' }).success).toBe(false);
    expect(deliverySchema.safeParse({ ...fired, digest: 'true' }).success).toBe(false);
    expect(deliverySchema.safeParse({ ...delivery, extra: 1 }).success).toBe(false);
    expect(deliverySchema.safeParse({ ...delivery, telegramUser: '@name' }).success).toBe(false);
    expect(deliverySchema.safeParse({ ...delivery, href: '//evil.example' }).success).toBe(false);
    expect(deliverySchema.safeParse({ ...delivery, text: 'x'.repeat(4097) }).success).toBe(false);
  });

  it('refuses an unknown query field instead of reading the first page', () => {
    expect(deliveryQuerySchema.parse({}).limit).toBe(20);
    expect(deliveryQuerySchema.safeParse({ cursr: 'abc' }).success).toBe(false);
  });
});

describe('web_only problem', () => {
  it('is a 403 problem that names the web path', () => {
    const problem = {
      type: 'about:blank',
      title: 'Web only',
      status: 403,
      code: 'web_only',
      webPath: '/wallets',
    };
    expect(webOnlyProblemSchema.safeParse(problem).success).toBe(true);
    expect(problemSchema.safeParse(problem).success).toBe(true);
    expect(webOnlyProblemSchema.safeParse({ ...problem, webPath: 'https://evil.example' }).success).toBe(false);
  });
});
