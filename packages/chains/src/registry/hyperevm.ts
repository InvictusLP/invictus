import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const hyperevm: ChainSpec = { id: createChainId('eip155:999'), slug: 'HYPEREVM', blockMs: 1000 };
