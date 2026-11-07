import { createChainId } from '@invictus/core';
import type { ChainSpec } from './spec.ts';

export const solana: ChainSpec = {
  id: createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  slug: 'SOLANA',
  blockMs: 400,
};
