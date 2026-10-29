import { accountWalletSchema, problemSchema, walletListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const start = () => createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const list = (runtime: ReturnType<typeof start>) => walletListSchema.parse(runtime.request('/v1/me/wallets').body);
const make = (
  runtime: ReturnType<typeof start>,
  privyWalletId: string,
  family: 'evm' | 'solana' = 'evm',
  idempotencyKey = privyWalletId,
) =>
  runtime.request('/v1/me/wallets', {
    method: 'POST',
    body: { family, name: 'New', privyWalletId, origin: 'created' },
    idempotencyKey,
  });

describe('the mock wallets, as the API keeps them', () => {
  it('lists only registry tokens, in base units', () => {
    const { wallets } = list(start());
    const holdings = wallets.flatMap((wallet) => wallet.holdings);
    expect(holdings.some((holding) => holding.token.name.includes('claim-rewards'))).toBe(false);
    for (const holding of holdings) expect(holding.amount).toMatch(/^(0|[1-9]\d*)$/);
  });

  it('registers a made wallet, shows it on the next read, and answers it in the contract shape', () => {
    const runtime = start();
    const before = list(runtime).wallets.length;
    const answer = make(runtime, 'privy-new-1');
    expect(answer.status).toBe(201);
    const wallet = accountWalletSchema.parse(answer.body);
    expect(list(runtime).wallets.map((item) => item.id)).toContain(wallet.id);
    expect(list(runtime).wallets).toHaveLength(before + 1);
  });

  it('refuses the same wallet twice and a sixth of one family', () => {
    const runtime = start();
    expect(make(runtime, 'privy-twice').status).toBe(201);
    expect(make(runtime, 'privy-twice', 'evm', 'another-key').status).toBe(409);
    let status = 201;
    for (let index = 0; index < 6 && status === 201; index++) status = make(runtime, `privy-many-${index}`).status;
    expect(status).toBe(409);
    expect(list(runtime).wallets.filter((wallet) => wallet.family === 'evm').length).toBe(5);
  });

  it.each(['evm', 'solana'] as const)('replays the first %s creation response without changing wallets', (family) => {
    const runtime = start();
    const first = make(runtime, 'privy-retry', family);
    expect(first.status).toBe(201);
    const wallet = accountWalletSchema.parse(first.body);
    const path = `/v1/me/wallets/${encodeURIComponent(wallet.id)}`;
    expect(runtime.request(path, { method: 'PATCH', body: { name: 'Renamed' } }).status).toBe(200);
    expect(make(runtime, 'privy-retry', family)).toEqual(first);
    expect(list(runtime).wallets.find((item) => item.id === wallet.id)?.name).toBe('Renamed');

    for (let index = 0; list(runtime).wallets.filter((item) => item.family === family).length < 5; index++) {
      expect(make(runtime, `privy-fill-${index}`, family).status).toBe(201);
    }
    expect(make(runtime, 'privy-retry', family)).toEqual(first);
    expect(list(runtime).wallets.filter((item) => item.family === family)).toHaveLength(5);

    expect(runtime.request(path, { method: 'DELETE' }).status).toBe(204);
    expect(make(runtime, 'privy-retry', family)).toEqual(first);
    expect(list(runtime).wallets.filter((item) => item.family === family)).toHaveLength(4);
  });

  it('refuses an import without a step-up', () => {
    const answer = start().request('/v1/me/wallets', {
      method: 'POST',
      body: { family: 'evm', name: 'Old', privyWalletId: 'privy-import', origin: 'imported' },
    });
    expect(answer.status).toBe(400);
    expect(problemSchema.safeParse(answer.body).success).toBe(true);
  });

  it.each([':', '%3A', '%3a'])('renames and removes wallets with %s separating family and address', (separator) => {
    for (const family of ['evm', 'solana']) {
      const runtime = start();
      const first = list(runtime).wallets.find((wallet) => wallet.family === family);
      if (!first) throw new Error('the mock has no wallet');
      const path = `/v1/me/wallets/${first.id.replace(':', separator)}`;
      const renamed = runtime.request(path, { method: 'PATCH', body: { name: 'Savings' } });
      expect(renamed.status).toBe(200);
      expect(accountWalletSchema.parse(renamed.body).id).toBe(first.id);
      expect(accountWalletSchema.parse(renamed.body).name).toBe('Savings');
      expect(runtime.request(path, { method: 'DELETE' }).status).toBe(204);
      expect(list(runtime).wallets.map((wallet) => wallet.id)).not.toContain(first.id);
      expect(runtime.request(path, { method: 'DELETE' }).status).toBe(404);
    }
  });
});
