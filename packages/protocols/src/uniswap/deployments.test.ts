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

  it('has the Robinhood factory and pool manager that the ABIs were fetched from', () => {
    expect(deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`)).toEqual([
      'eip155:4663 v3 factory',
      'eip155:4663 v4 poolManager',
    ]);
    expect(deployments.find((deployment) => deployment.role === 'factory')?.address).toBe(
      sources['v3-factory.json'].address,
    );
    expect(deployments.find((deployment) => deployment.role === 'poolManager')?.address).toBe(
      sources['v4-pool-manager.json'].address,
    );
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual(['v3-factory.json', 'v3-pool.json', 'v4-pool-manager.json']);
    for (const source of Object.values(sources)) {
      expect(source).toMatchObject({
        source: 'Sourcify',
        match: 'match',
        fetchedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      expect(source.url).toBe(`https://sourcify.dev/server/v2/contract/4663/${source.address}`);
    }
  });
});
