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
      // Every value is measured, in cents: compared as integers, never through a float.
      const risk = items.map((item) => {
        expect(item.valueAtRiskUsd.status).toBe('exact');
        const value = item.valueAtRiskUsd.status === 'exact' ? item.valueAtRiskUsd.value : '';
        expect(value).toMatch(/^\d+\.\d{2}$/);
        return BigInt(value.replace('.', ''));
      });
      expect(risk).toEqual([...risk].sort((a, b) => (a === b ? 0 : a > b ? -1 : 1)));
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
    const permit2 = items.filter((item) => item.via === 'permit2');
    expect(permit2.length).toBeGreaterThan(0);
    expect(permit2.every((item) => item.expiresAt !== null)).toBe(true);
    const direct = items.filter((item) => item.via === 'direct');
    expect(direct.length).toBeGreaterThan(0);
    expect(direct.every((item) => item.expiresAt === null)).toBe(true);
  });

  it('continues a truncated page by its cursor and ends it with null', () => {
    const runtime = start();
    const evm = walletsOf(runtime).find((wallet) => wallet.family === 'evm');
    if (!evm) throw new Error('the mock has no EVM wallet');
    const all = approvalPageSchema.parse(approvalsOf(runtime, evm.id).body).items;
    expect(all.length).toBeGreaterThan(1);
    const seen: string[] = [];
    let query = '?limit=1';
    for (let pages = 0; pages < 10; pages += 1) {
      const page = approvalPageSchema.parse(approvalsOf(runtime, evm.id, query).body);
      seen.push(...page.items.map((item) => `${item.token.address}/${item.spender.address}`));
      if (page.nextCursor === null) break;
      query = `?limit=1&cursor=${page.nextCursor}`;
    }
    expect(seen).toEqual(all.map((item) => `${item.token.address}/${item.spender.address}`));
    expect(approvalsOf(runtime, evm.id, '?cursor=abc').status).toBe(400);
  });

  it('gives no EVM router name to a Solana spender', () => {
    const runtime = start();
    const solana = walletsOf(runtime).find((wallet) => wallet.family === 'solana');
    if (!solana) throw new Error('the mock has no Solana wallet');
    const { items } = approvalPageSchema.parse(approvalsOf(runtime, solana.id).body);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.spender.label === null && item.via === 'spl-delegate')).toBe(true);
  });

  it("answers 404 for a wallet that is not the account's and refuses a bad query", () => {
    const runtime = start();
    expect(approvalsOf(runtime, 'evm:0x0000000000000000000000000000000000000000').status).toBe(404);
    const first = walletsOf(runtime)[0];
    if (!first) throw new Error('the mock has no wallet');
    expect(approvalsOf(runtime, first.id, '?limit=0').status).toBe(400);
  });
});
