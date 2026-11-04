import { describe, expect, it } from 'vitest';
import { settingsPatchSchema } from './settings.ts';

describe('settings keyed by chain', () => {
  it('takes some chains only, a chain left out keeping its default', () => {
    expect(
      settingsPatchSchema.safeParse({ gasReserve: { base: '1000' }, explorers: { solana: 'solscan' } }).success,
    ).toBe(true);
  });

  it('refuses a key that is no chain slug', () => {
    expect(settingsPatchSchema.safeParse({ gasReserve: { 'eip155:8453': '1000' } }).success).toBe(false);
  });
});
