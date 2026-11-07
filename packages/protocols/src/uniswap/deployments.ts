import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'v2' | 'v3' | 'v4', 'factory' | 'poolManager' | 'positionManager'>;

export const deployments: readonly Deployment[] = [
  {
    chain: createChainId('eip155:1'),
    variant: 'v2',
    role: 'factory',
    address: '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f',
    source: 'Uniswap docs, Ethereum v2 factory',
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'v3',
    role: 'factory',
    address: '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'v3',
    role: 'positionManager',
    address: '0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x8366a39CC670B4001A1121B8F6A443A643e40951',
    source: 'Uniswap sdk-core 7.19.4',
  },
];
