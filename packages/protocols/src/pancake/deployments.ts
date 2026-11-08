import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'v3', 'factory'> | Contract<'infinity-cl' | 'infinity-bin', 'poolManager'>;

const V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const source = 'PancakeSwap docs, v3 factory';

export const deployments: readonly Deployment[] = [
  { chain: createChainId('eip155:1'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
  { chain: createChainId('eip155:56'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
  { chain: createChainId('eip155:8453'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
  {
    chain: createChainId('eip155:56'),
    variant: 'infinity-cl',
    role: 'poolManager',
    address: '0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b',
    source: 'PancakeSwap docs, Infinity CL pool manager',
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'infinity-cl',
    role: 'poolManager',
    address: '0xeE04c68742e6Bf434bE8039580D2e89BBE55bc6f',
    source: 'PancakeSwap docs, Infinity CL pool manager',
  },
  {
    chain: createChainId('eip155:56'),
    variant: 'infinity-bin',
    role: 'poolManager',
    address: '0xC697d2898e0D09264376196696c51D7aBbbAA4a9',
    source: 'PancakeSwap docs, Infinity Bin pool manager',
  },
  {
    chain: createChainId('eip155:8453'),
    variant: 'infinity-cl',
    role: 'poolManager',
    address: '0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b',
    source: 'PancakeSwap docs, Infinity CL pool manager',
  },
  {
    chain: createChainId('eip155:8453'),
    variant: 'infinity-bin',
    role: 'poolManager',
    address: '0xC697d2898e0D09264376196696c51D7aBbbAA4a9',
    source: 'PancakeSwap docs, Infinity Bin pool manager',
  },
  {
    chain: createChainId('eip155:5042'),
    variant: 'infinity-cl',
    role: 'poolManager',
    address: '0xa0FfB9c1CE1Fe56963B0321B32E7A0302114058b',
    source: 'PancakeSwap docs, Infinity CL pool manager',
  },
];
