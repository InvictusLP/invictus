import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const robinhood: ChainSpec = { id: createChainId('eip155:4663'), slug: 'ROBINHOOD', blockMs: 100 };
