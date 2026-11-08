import { createChainId } from '@invictus/core';
import type { Deployment as Contract } from '../deployment.ts';

export type Deployment = Contract<'v3' | 'dlmm', 'factory'>;

export const deployments: readonly Deployment[] = [
  {
    chain: createChainId('eip155:4663'),
    variant: 'v3',
    role: 'factory',
    address: '0xE0c4ceb92d08CA985bB70fe0a22fEb121A9854A8',
    source: 'Ramses docs, v3 factory',
  },
  {
    chain: createChainId('eip155:999'),
    variant: 'v3',
    role: 'factory',
    address: '0x07E60782535752be279929e2DFfDd136Db2e6b45',
    source: "Ramses docs, v3 factory; same runtime code as Robinhood's but for its metadata hash",
  },
  {
    chain: createChainId('eip155:4663'),
    variant: 'dlmm',
    role: 'factory',
    address: '0xdcD5F77697914E27f56FD263EF82923C8524AbAc',
    source: 'Ramses docs, DLMM factory',
  },
];
