import { createChainId } from '@invictus/core';

const solana = createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');

/** The Solana programs of Raydium's variants; a program changes only through review. */
export const raydiumPrograms = [
  { chain: solana, variant: 'cpmm', address: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', source: 'Raydium docs' },
] as const;
