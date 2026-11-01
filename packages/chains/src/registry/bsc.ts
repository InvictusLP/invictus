import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const bsc: ChainSpec = { id: createChainId('eip155:56'), slug: 'BSC', blockMs: 450 };
