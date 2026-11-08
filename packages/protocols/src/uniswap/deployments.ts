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
  {
    chain: createChainId('eip155:1'),
    variant: 'v3',
    role: 'factory',
    address: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:1'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x000000000004444c5dc75cB358380D2e3dE08A90',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:8453'),
    variant: 'v3',
    role: 'factory',
    address: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:8453'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x498581fF718922c3f8e6A244956aF099B2652b2b',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:56'),
    variant: 'v3',
    role: 'factory',
    address: '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:56'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:5042'),
    variant: 'v3',
    role: 'factory',
    address: '0xf0db7b58379503491d857dB50AC9ece64c653918',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:5042'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x8366a39CC670B4001A1121B8F6A443A643e40951',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:999'),
    variant: 'v3',
    role: 'factory',
    address: '0xf0db7b58379503491d857dB50AC9ece64c653918',
    source: 'Uniswap sdk-core 7.19.4',
  },
  {
    chain: createChainId('eip155:999'),
    variant: 'v4',
    role: 'poolManager',
    address: '0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F',
    source: 'Uniswap docs, HyperEVM v4 pool manager',
  },
];
