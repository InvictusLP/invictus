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

  it('has the v3 factory on Ethereum, BSC and Base, the one its ABI was fetched from', () => {
    expect(deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`)).toEqual([
      'eip155:1 v3 factory',
      'eip155:56 v3 factory',
      'eip155:8453 v3 factory',
    ]);
    for (const deployment of deployments) expect(deployment.address).toBe(sources['v3-factory.json'].address);
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual(['v3-factory.json', 'v3-pool.json']);
    for (const source of Object.values(sources)) {
      expect(source).toMatchObject({
        source: 'Sourcify',
        match: 'match',
        fetchedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      expect(source.url).toBe(
        `https://sourcify.dev/server/v2/contract/${source.chain.split(':')[1]}/${source.address}`,
      );
    }
  });
});
