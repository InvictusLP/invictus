import { approvalPageSchema, walletListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const start = (scenario = 'healthy') => createMockRuntime({ scenario, epoch: BUILD_EPOCH, frozen: true });
const walletsOf = (runtime: ReturnType<typeof start>) =>
  walletListSchema.parse(runtime.request('/v1/me/wallets').body).wallets;
const approvalsOf = (runtime: ReturnType<typeof start>, id: string, query = '') =>
  runtime.request(`/v1/me/wallets/${encodeURIComponent(id)}/approvals${query}`);

describe('the mock approvals', () => {
  it('lists what may spend each wallet, the largest value at risk first', () => {
    const runtime = start();
    let checked = 0;
    for (const wallet of walletsOf(runtime)) {
      const { items } = approvalPageSchema.parse(approvalsOf(runtime, wallet.id).body);
      const risk = items.map((item) =>
        item.valueAtRiskUsd.status === 'exact' ? Number(item.valueAtRiskUsd.value) : 0,
      );
      expect(risk).toEqual([...risk].sort((a, b) => b - a));
      for (const item of items) expect(item.token.address).not.toBeNull();
      checked += items.length;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('marks an unlimited allowance and an expiring Permit2 one', () => {
    const runtime = start();
    const evm = walletsOf(runtime).find((wallet) => wallet.family === 'evm');
    if (!evm) throw new Error('the mock has no EVM wallet');
    const { items } = approvalPageSchema.parse(approvalsOf(runtime, evm.id).body);
    expect(items.some((item) => item.unlimited)).toBe(true);
    expect(items.filter((item) => item.via === 'permit2').every((item) => item.expiresAt !== null)).toBe(true);
    expect(items.filter((item) => item.via === 'direct').every((item) => item.expiresAt === null)).toBe(true);
  });

  it("answers 404 for a wallet that is not the account's and refuses a bad query", () => {
    const runtime = start();
    expect(approvalsOf(runtime, 'evm:0x0000000000000000000000000000000000000000').status).toBe(404);
    const first = walletsOf(runtime)[0];
    if (!first) throw new Error('the mock has no wallet');
    expect(approvalsOf(runtime, first.id, '?limit=0').status).toBe(400);
  });
});
