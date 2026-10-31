import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const arc: ChainSpec = { id: createChainId('eip155:5042'), slug: 'ARC', blockMs: 500 };
