import { describe, expect, it } from 'vitest';
import { accountWalletSchema, stepUpRequestSchema } from './account.ts';
import { settingsChangeSchema } from './settings.ts';
import { walletCreateSchema, walletListSchema } from './wallets.ts';

describe('account wallets', () => {
  const wallet = { id: 'evm:0xabc', family: 'evm', address: '0xabc', name: 'Main' };

  it('requires a null Privy identifier for linked wallets', () => {
    expect(accountWalletSchema.safeParse({ ...wallet, kind: 'linked', privyWalletId: null }).success).toBe(true);
    const result = accountWalletSchema.safeParse({ ...wallet, kind: 'linked', privyWalletId: 'pw_1' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['privyWalletId']);
  });

  it('preserves embedded wallet identifier validation', () => {
    for (const privyWalletId of [null, 'pw_1'])
      expect(accountWalletSchema.safeParse({ ...wallet, kind: 'embedded', privyWalletId }).success).toBe(true);
    for (const privyWalletId of ['', 'x'.repeat(129), undefined])
      expect(accountWalletSchema.safeParse({ ...wallet, kind: 'embedded', privyWalletId }).success).toBe(false);
  });
});

describe('account writes', () => {
  it('steps up a send for its operation only', () => {
    expect(stepUpRequestSchema.safeParse({ action: 'send', operationId: 'op_12345678' }).success).toBe(true);
    expect(stepUpRequestSchema.safeParse({ action: 'send' }).success).toBe(false);
    expect(stepUpRequestSchema.safeParse({ action: 'export-key' }).success).toBe(true);
  });

  it('needs a step-up to import a wallet', () => {
    const wallet = { family: 'evm', name: 'Main', privyWalletId: 'pw_1', origin: 'imported' };
    expect(walletCreateSchema.safeParse(wallet).success).toBe(false);
    expect(walletCreateSchema.safeParse({ ...wallet, stepUpId: 'su_12345678' }).success).toBe(true);
    expect(walletCreateSchema.safeParse({ ...wallet, origin: 'created' }).success).toBe(true);
  });

  it('changes settings by revision, with null as a reset and nothing unknown', () => {
    expect(settingsChangeSchema.safeParse({ revision: 3, changes: { maxGasUsd: null } }).success).toBe(true);
    expect(settingsChangeSchema.safeParse({ revision: 3, changes: { deadlineSeconds: 60 } }).success).toBe(true);
    expect(settingsChangeSchema.safeParse({ revision: 3, changes: { deadlineSeconds: 45 } }).success).toBe(false);
    expect(settingsChangeSchema.safeParse({ revision: 3, changes: {} }).success).toBe(false);
    expect(settingsChangeSchema.safeParse({ revision: 3, changes: { theme: 'light' } }).success).toBe(false);
  });
});

describe('wallet holdings', () => {
  const holding = {
    token: { chain: 'eip155:1', address: null, symbol: 'ETH', name: 'Ether', logoUrl: null, decimals: 18 },
    issuance: null,
    amount: '1500000000000000000',
    reserved: '0',
    available: '1500000000000000000',
    inTransit: '0',
    priceUsd: { status: 'unavailable', reason: 'no price route' },
    valueUsd: { status: 'unavailable', reason: 'no price route' },
    percent: null,
  };
  const list = (h: object) => ({
    totalUsd: { status: 'unavailable', reason: 'no price route' },
    wallets: [
      {
        id: 'evm:0xabc',
        name: 'Main',
        kind: 'embedded',
        family: 'evm',
        address: '0xabc',
        valueUsd: { status: 'unavailable', reason: 'no price route' },
        percent: null,
        holdings: [h],
      },
    ],
    asOf: 1,
  });

  it('holds base units and lists registry tokens only', () => {
    expect(walletListSchema.safeParse(list(holding)).success).toBe(true);
    expect(walletListSchema.safeParse(list({ ...holding, amount: '1.5' })).success).toBe(false);
    expect(
      walletListSchema.parse(list({ ...holding, listing: 'discovered' })).wallets[0]?.holdings[0],
    ).not.toHaveProperty('listing');
  });
});
