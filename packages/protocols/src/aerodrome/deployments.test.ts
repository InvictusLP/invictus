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

  it('has the Base v2 and Slipstream factories that the ABIs were fetched from', () => {
    expect(deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`)).toEqual([
      'eip155:8453 v2 factory',
      'eip155:8453 slipstream factory',
    ]);
    expect(deployments[0]?.address).toBe(sources['v2-factory.json'].address);
    expect(deployments[1]?.address).toBe(sources['slipstream-factory.json'].address);
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual([
      'slipstream-factory.json',
      'slipstream-pool.json',
      'v2-factory.json',
      'v2-pool.json',
    ]);
    for (const entry of Object.values(sources)) {
      expect(entry.url).toContain(entry.address);
      expect(entry).toMatchObject({ source: 'Sourcify', match: 'match', fetchedOn: '2026-11-07' });
    }
  });
});
