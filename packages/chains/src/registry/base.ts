import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const base: ChainSpec = { id: createChainId('eip155:8453'), slug: 'BASE', blockMs: 2000 };
