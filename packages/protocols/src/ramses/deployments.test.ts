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

  it('has the v3 factories of Robinhood and HyperEVM, the DLMM factory of Robinhood and the v2 factory of HyperEVM', () => {
    expect(deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`)).toEqual([
      'eip155:4663 v3 factory',
      'eip155:999 v3 factory',
      'eip155:4663 dlmm factory',
      'eip155:999 v2 factory',
    ]);
    expect(deployments[2]?.address).toBe(sources['dlmm-factory.json'].address);
    expect(deployments[0]?.address).toBe(sources['v3-factory.json'].address);
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual([
      'dlmm-factory.json',
      'dlmm-pair.json',
      'v3-factory.json',
      'v3-pool.json',
    ]);
    for (const entry of Object.values(sources)) {
      expect(entry.url).toContain(entry.address);
      expect(entry).toMatchObject({ source: 'Sourcify', match: 'match', fetchedOn: '2026-11-07' });
    }
  });
});
