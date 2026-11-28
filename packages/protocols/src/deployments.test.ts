import { describe, expect, it } from 'vitest';
import { aerodrome, meteora, metric, pancake, ramses, raydium, uniswap } from './index.ts';

/** The product's coverage table: every chain with the variants of each protocol deployed on it. */
const TABLE: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'eip155:1': { uniswap: ['v2', 'v3', 'v4'], pancake: ['v3'], metric: ['omm'] },
  'eip155:8453': {
    uniswap: ['v3', 'v4'],
    pancake: ['v3', 'infinity-cl', 'infinity-bin'],
    aerodrome: ['v2', 'slipstream'],
  },
  'eip155:56': { uniswap: ['v3', 'v4'], pancake: ['v3', 'infinity-cl', 'infinity-bin'], metric: ['omm'] },
  'eip155:4663': { uniswap: ['v3', 'v4'], pancake: ['infinity-cl'], ramses: ['v3', 'dlmm'], metric: ['omm'] },
  'eip155:5042': { uniswap: ['v3', 'v4'], pancake: ['infinity-cl'] },
  'eip155:999': { uniswap: ['v3', 'v4'], ramses: ['v2', 'v3'] },
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': { meteora: ['dlmm', 'damm-v2'], raydium: ['clmm', 'cpmm'] },
};

const registered = (): string[] => [
  ...Object.entries({ uniswap, pancake, aerodrome, ramses, metric }).flatMap(([protocol, { deployments }]) =>
    deployments.map((deployment) => `${deployment.chain} ${protocol} ${deployment.variant}`),
  ),
  ...[meteora.dlmmProgram, meteora.dammV2Program].map((p) => `${p.chain} meteora ${p.variant}`),
  ...raydium.raydiumPrograms.map((p) => `${p.chain} raydium ${p.variant}`),
];

describe('deployment table', () => {
  it('registers a deployment for every cell, and none outside the table', () => {
    const cells = Object.entries(TABLE).flatMap(([chain, protocols]) =>
      Object.entries(protocols).flatMap(([protocol, variants]) =>
        variants.map((variant) => `${chain} ${protocol} ${variant}`),
      ),
    );
    expect([...new Set(registered())].sort()).toEqual(cells.sort());
  });
});
