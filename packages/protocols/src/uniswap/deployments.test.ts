import { createChainId } from '@invictus/core';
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

  it('registers the HyperEVM v4 pool manager', () => {
    expect(
      deployments.find((deployment) => deployment.chain === createChainId('eip155:999') && deployment.variant === 'v4'),
    ).toMatchObject({
      role: 'poolManager',
      address: '0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F',
    });
  });

  it('has the Ethereum v2 factory, and the Robinhood v3 factory and position manager and v4 pool manager, that the ABIs were fetched from', () => {
    const keys = deployments.map((deployment) => `${deployment.chain} ${deployment.variant} ${deployment.role}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'eip155:1 v2 factory',
        'eip155:4663 v3 factory',
        'eip155:4663 v3 positionManager',
        'eip155:4663 v4 poolManager',
      ]),
    );
    expect(deployments.find((deployment) => deployment.variant === 'v2')?.address).toBe(
      sources['v2-factory.json'].address,
    );
    expect(
      deployments.find((deployment) => deployment.variant === 'v3' && deployment.chain === createChainId('eip155:4663'))
        ?.address,
    ).toBe(sources['v3-factory.json'].address);
    expect(deployments.find((deployment) => deployment.role === 'positionManager')?.address).toBe(
      sources['v3-position-manager.json'].address,
    );
    expect(deployments.find((deployment) => deployment.role === 'poolManager')?.address).toBe(
      sources['v4-pool-manager.json'].address,
    );
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual([
      'v2-factory.json',
      'v2-pair.json',
      'v3-factory.json',
      'v3-pool.json',
      'v3-position-manager.json',
      'v4-pool-manager.json',
    ]);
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
