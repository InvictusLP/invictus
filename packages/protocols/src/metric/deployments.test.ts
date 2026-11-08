import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import sources from './abi/sources.json' with { type: 'json' };
import { deployments } from './deployments.ts';

describe('deployments', () => {
  it('lists checksummed addresses with their source, once per chain, variant and role', () => {
    for (const deployment of deployments) {
      expect(deployment.address).toBe(getAddress(deployment.address));
      expect(deployment.source).not.toBe('');
    }
    const keys = deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('has the factory on Ethereum, BSC and Robinhood, the one its ABI was fetched from', () => {
    expect(deployments.map((deployment) => deployment.chain)).toEqual(['eip155:1', 'eip155:56', 'eip155:4663']);
    for (const deployment of deployments) expect(deployment.address).toBe(sources['factory.json'].address);
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual(['factory.json', 'pool.json']);
    for (const entry of Object.values(sources)) {
      expect(entry.url).toContain(entry.address);
      expect(entry).toMatchObject({ source: 'Sourcify', match: 'match', fetchedOn: '2026-11-08' });
    }
  });
});
