import type { TokenLookup } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { acknowledgementOf, unusableReason } from './unverified';

const token = {
  chain: 'ethereum' as const,
  address: `0x${'7'.repeat(40)}`,
  symbol: 'NEW',
  name: 'New',
  logo: null,
  decimals: 18,
};
const lookup = (security: TokenLookup['security']): TokenLookup => ({
  token,
  tier: null,
  security,
  priceUsd: { status: 'unavailable', reason: 'none' },
  asOf: 1,
});
type Security = Extract<TokenLookup['security'], { status: 'exact' }>['value'];
const clear: Security = {
  checks: [{ check: 'honeypot', risk: 'none', source: 'goplus' }],
  buyTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  sellTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
  holders: null,
  topHoldersPercent: null,
  lockedLiquidityPercent: null,
};

describe('an unverified token', () => {
  it('may be confirmed when its security answered with no danger', () => {
    expect(unusableReason(lookup({ status: 'exact', value: clear, observedAt: 1 }))).toBeNull();
  });

  it('cannot be used with a danger check or with no security answer', () => {
    const honeypot: Security = { ...clear, checks: [{ check: 'honeypot', risk: 'danger', source: 'goplus' }] };
    expect(unusableReason(lookup({ status: 'exact', value: honeypot, observedAt: 1 }))).toBe(
      'It failed the honeypot check, so it cannot be swapped',
    );
    expect(unusableReason(lookup({ status: 'unavailable', reason: 'no answer' }))).toBe(
      'Its security could not be checked, so it cannot be swapped',
    );
  });

  it('is named in the request only once confirmed, in any letter case', () => {
    const sides = { pays: { address: null, symbol: 'ETH' }, receives: { address: token.address, symbol: 'NEW' } };
    expect(acknowledgementOf({ unverified: [] }, sides, new Set())).toEqual({ addresses: [], missing: null });
    expect(acknowledgementOf({ unverified: ['receives'] }, sides, new Set())).toEqual({
      addresses: [],
      missing: 'NEW',
    });
    expect(acknowledgementOf({ unverified: ['receives'] }, sides, new Set([token.address.toLowerCase()]))).toEqual({
      addresses: [token.address],
      missing: null,
    });
    expect(acknowledgementOf({ unverified: ['pays'] }, sides, new Set(['eth']))).toEqual({
      addresses: [],
      missing: 'ETH',
    });
  });
});
