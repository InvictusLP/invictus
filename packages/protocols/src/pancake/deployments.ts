import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'v3', 'factory'>;

const V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const source = 'PancakeSwap docs, v3 factory';

export const deployments: readonly Deployment[] = [
  { chain: createChainId('eip155:1'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
  { chain: createChainId('eip155:56'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
  { chain: createChainId('eip155:8453'), variant: 'v3', role: 'factory', address: V3_FACTORY, source },
];
