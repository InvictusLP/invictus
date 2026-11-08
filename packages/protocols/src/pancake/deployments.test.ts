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
    const factories = deployments.filter((deployment) => deployment.variant === 'v3');
    expect(factories.map((deployment) => deployment.chain)).toEqual(['eip155:1', 'eip155:56', 'eip155:8453']);
    for (const deployment of factories) expect(deployment.address).toBe(sources['v3-factory.json'].address);
  });

  it('has the Infinity Bin pool manager on BSC and Base, the one its ABI was fetched from', () => {
    const managers = deployments.filter((deployment) => deployment.variant === 'infinity-bin');
    expect(managers.map((deployment) => deployment.chain)).toEqual(['eip155:56', 'eip155:8453']);
    for (const manager of managers) expect(manager.address).toBe(sources['infinity-bin-pool-manager.json'].address);
  });

  it('has the Infinity CL pool manager on BSC, Robinhood, Base and Arc', () => {
    const managers = deployments.filter((deployment) => deployment.variant === 'infinity-cl');
    expect(managers.map((deployment) => deployment.chain)).toEqual([
      'eip155:56',
      'eip155:4663',
      'eip155:8453',
      'eip155:5042',
    ]);
    for (const chain of ['eip155:56', 'eip155:8453', 'eip155:5042'])
      expect(managers.find((manager) => manager.chain === chain)?.address).toBe(
        sources['infinity-cl-pool-manager.json'].address,
      );
  });
});

describe('ABI sources', () => {
  it('records the source, URL, match and fetch date of every ABI file', () => {
    expect(Object.keys(sources).sort()).toEqual([
      'infinity-bin-pool-manager.json',
      'infinity-cl-pool-manager.json',
      'v3-factory.json',
      'v3-pool.json',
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
