import { describe, expect, it } from 'vitest';
import { operations } from '../src/index.ts';
import { type ConformanceFixtures, conformanceCases, NOT_COVERED } from './conformance.ts';

const fixtures: ConformanceFixtures = {
  pool: { chain: 'eip155:8453', protocol: 'uniswap', variant: 'v3', deployment: 'base', poolKey: '0xabc' },
  tokenAddress: '0xdef',
  positionId: 'position12345',
  walletId: 'wallet123456',
};

describe('conformance cases', () => {
  const cases = conformanceCases(fixtures);

  it('has a case for every read, or names why not', () => {
    const reads = operations
      .filter((operation) => operation.method === 'get')
      .map((operation) => operation.operationId);
    const accounted = [...cases.map((entry) => entry.operationId), ...Object.keys(NOT_COVERED)];
    expect(accounted.sort()).toEqual([...reads].sort());
  });

  it('fills every path parameter and sends nothing unresolved', () => {
    for (const { operationId, url } of cases) expect(url, operationId).not.toMatch(/[{}]/);
    const replay = cases.find((entry) => entry.operationId === 'getPositionReplay');
    expect(replay?.url).toBe('/v1/me/positions/position12345/replay');
    expect(cases.find((entry) => entry.operationId === 'listApprovals')?.url).toBe(
      '/v1/me/wallets/wallet123456/approvals',
    );
  });

  it('names who sends each case', () => {
    expect(cases.find((entry) => entry.operationId === 'listPools')?.caller).toBe('anon');
    expect(cases.find((entry) => entry.operationId === 'getMe')?.caller).toBe('session');
    expect(cases.find((entry) => entry.operationId === 'listDeliveries')?.caller).toBe('service');
  });
});
