import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'v2' | 'slipstream', 'factory'>;

export const deployments: readonly Deployment[] = [
  {
    chain: createChainId('eip155:8453'),
    variant: 'v2',
    role: 'factory',
    address: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da',
    source: 'Aerodrome docs, v2 pool factory',
  },
  {
    chain: createChainId('eip155:8453'),
    variant: 'slipstream',
    role: 'factory',
    address: '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A',
    source: 'Aerodrome docs, Slipstream pool factory',
  },
];
