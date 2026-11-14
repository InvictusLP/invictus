import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'omm', 'factory'>;

/**
 * One factory address on every chain (issue #482). Metric is live on Ethereum, BSC and Robinhood. The same code
 * (21,451 bytes) is also at it on Base and HyperEVM, which are not registered because Metric is not live there; Arc
 * has no code. Sourcify verifies the factory on Ethereum and on Robinhood, and Robinhood's code hashes the same as
 * Ethereum's.
 */
const FACTORY = '0x2a53833cc95548cf52c7b159110e22D3a9018f32';

export const deployments: readonly Deployment[] = [
  {
    chain: createChainId('eip155:1'),
    variant: 'omm',
    role: 'factory',
    address: FACTORY,
    source: 'Issue #482 (Metric docs, as the issue cites them), pool factory; code read on chain',
  },
  {
    chain: createChainId('eip155:56'),
    variant: 'omm',
    role: 'factory',
    address: FACTORY,
    source: 'Issue #482 (Metric docs, as the issue cites them), pool factory; code read on chain',
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'omm',
    role: 'factory',
    address: FACTORY,
    source:
      'Issue #482 (Metric docs, as the issue cites them), pool factory; code read on chain, same bytes as Ethereum',
  },
];
