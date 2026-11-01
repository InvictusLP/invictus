import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const ethereum: ChainSpec = { id: createChainId('eip155:1'), slug: 'ETHEREUM', blockMs: 12000 };
