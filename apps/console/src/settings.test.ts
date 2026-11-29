import { describe, expect, it } from 'vitest';
import { accessSchema, allowed, defaultAccess } from './settings.ts';

describe('the access setting', () => {
  it('accepts its default and refuses an idle time past the absolute one', () => {
    expect(accessSchema.safeParse(defaultAccess).success).toBe(true);
    expect(accessSchema.safeParse({ ...defaultAccess, sessionIdleMs: 90_000_000 }).success).toBe(false);
    expect(
      accessSchema.safeParse({ ...defaultAccess, sessionIdleMs: 7_200_000, sessionAbsoluteMs: 3_600_000 }).success,
    ).toBe(false);
  });

  it('refuses a field it does not know and an entry that is not an address or a range', () => {
    expect(accessSchema.safeParse({ ...defaultAccess, extra: 1 }).success).toBe(false);
    expect(accessSchema.safeParse({ ...defaultAccess, ipAllowlist: ['*'] }).success).toBe(false);
  });
});

describe('the address allowlist', () => {
  it('refuses every address while it is empty (default-deny)', () => {
    expect(allowed([], '203.0.113.9')).toBe(false);
    expect(allowed([], '100.100.1.1')).toBe(false);
    expect(allowed([], '::1')).toBe(false);
  });

  it('allows an exact address and a range, IPv4 and IPv6, and nothing else', () => {
    const list = ['203.0.113.9', '198.51.100.0/24', '2001:db8::/32'];
    expect(allowed(list, '203.0.113.9')).toBe(true);
    expect(allowed(list, '198.51.100.200')).toBe(true);
    expect(allowed(list, '::ffff:198.51.100.7')).toBe(true);
    expect(allowed(list, '2001:db8::1')).toBe(true);
    expect(allowed(list, '203.0.113.10')).toBe(false);
    expect(allowed(list, '2001:db9::1')).toBe(false);
    expect(allowed(list, 'not-an-address')).toBe(false);
  });
});
